import type { Db, Queryable } from '@/lib/db';
import { createAgent } from '@/lib/agents/admin';
import type { AgentRole } from '@/lib/agents/auth';
import { generateKey } from '@/lib/agents/keys';
import { lockWorldSlots, nextSlot } from '@/lib/items/policy';
import {
  ApprovalRequiredError,
  IllegalTransitionError,
  insertItem,
  NotFoundError,
  transitionTx,
  updateText,
  type Status,
} from '@/lib/items/repo';
import { RESERVED_WORLD_SLUGS } from '@/lib/public/scope';
import { commentAuthor, commentRef } from '@/lib/comments/admin';
import { decideAppeal } from '@/lib/comments/appeals';
import { resetReporter, resolveEscalation } from '@/lib/comments/owner-actions';
import { setTrust } from '@/lib/comments/trust';
import { withRetry } from '@/lib/comments/moderation';
import { isReasonCode } from '@/lib/comments/rejection-email';
import { commentsEnabled, contributorsEnabled, promosEnabled, socialEnabled, sponsorshipEnabled } from '@/lib/config';
import { promoHandlers } from '@/lib/promos/admin-actions';
import { requestHandlers } from '@/lib/requests/admin-actions';
import { reportHandlers } from '@/lib/reports/admin-actions';
import { approveLink, isContributed, lockContribution, markApproved, ownerDecision } from '@/lib/contributors/owner';
import { sendEmail, type EmailMessage } from '@/lib/email';
import { attachSponsorship, createSponsor, endSponsorship } from '@/lib/sponsorship/admin';
import { socialHandlers } from '@/lib/social/admin-actions';
import { dealHandlers } from '@/lib/deals/admin-actions';
import { videoHandlers } from '@/lib/social/video/admin-actions';
import { parseYouTubeId } from '@/lib/items/video';
import { linkBase } from './sessions';
import { audit } from './audit';
import { DONE, ERRORS, type DoneCode, type ErrorCode } from './messages';

// Every admin change, by name. runAction runs one inside a transaction and writes its audit_log row in the same
// transaction, so a change and its record land together or not at all. The admin comes from the server-side session,
// never from the form. Every id in the form is validated before it reaches SQL (and SQL is parameterised anyway).
// Each status change names the statuses it may start from and locks the item before checking.

export type AdminActionResult =
  | { ok: true; code: DoneCode; message: string; secret?: string }
  | { ok: false; status: 400 | 404 | 409; code: ErrorCode; message: string };

// mail: sent after the transaction commits (a failed send is logged and never undoes the change).
type Done = { code: DoneCode; target: string; detail?: Record<string, unknown>; secret?: string; mail?: EmailMessage };
type Ctx = { tx: Queryable; admin: { email: string }; form: URLSearchParams; now: Date };
type Handler = (c: Ctx) => Promise<Done>;

class ActionError extends Error {
  constructor(
    public readonly status: 400 | 404 | 409,
    public readonly code: ErrorCode,
  ) {
    super(ERRORS[code]);
  }
}
const bad = () => new ActionError(400, 'bad_input');
const missing = () => new ActionError(404, 'not_found');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9-]{3,80}$/;
const WORLD_SLUG = /^[a-z0-9-]{2,30}$/;
const AGENT_NAME = /^[a-z0-9-]{2,40}$/;

const field = (f: URLSearchParams, name: string) => (f.get(name) ?? '').trim();
function text(f: URLSearchParams, name: string, max: number, min = 1): string {
  const v = field(f, name);
  if (v.length < min || v.length > max) throw bad();
  return v;
}
function itemId(f: URLSearchParams): string {
  const id = field(f, 'id');
  if (!UUID.test(id)) throw missing();
  return id;
}
function intId(f: URLSearchParams): number {
  const id = field(f, 'id');
  if (!/^\d{1,12}$/.test(id)) throw missing();
  return Number(id);
}
const flag = (f: URLSearchParams, name: string) => {
  const v = field(f, name);
  if (v !== 'true' && v !== 'false') throw bad();
  return v === 'true';
};

type LockedItem = { status: Status; world_id: number; publish_at: Date | null; risk_tier: string };

// Locks the item and refuses unless it is in one of the statuses this action may start from.
async function lockItem(tx: Queryable, id: string, from: Status[]): Promise<LockedItem> {
  const r = await tx.query<LockedItem>('SELECT status, world_id, publish_at, risk_tier FROM items WHERE id = $1 FOR UPDATE', [id]);
  const item = r.rows[0];
  if (!item) throw missing();
  if (!from.includes(item.status)) throw new ActionError(409, 'wrong_status');
  return item;
}

async function worldBySlug(tx: Queryable, slug: string): Promise<{ id: number; slug: string }> {
  const r = await tx.query<{ id: number; slug: string }>('SELECT id, slug FROM worlds WHERE slug = $1', [slug]);
  if (!r.rows[0]) throw bad();
  return r.rows[0];
}

async function one(tx: Queryable, sql: string, params: unknown[]): Promise<void> {
  const r = await tx.query(sql, params);
  if (!r.rowCount) throw missing();
}

// Comments (plan 7A): the author of the comment named in the form (an id or a comment link), or 404.
async function commentAccount(tx: Queryable, f: URLSearchParams): Promise<{ comment: string; accountId: string }> {
  const found = await commentAuthor(tx, field(f, 'comment'));
  if (!found) throw missing();
  return found;
}

// Comment moderation (plan 7B): the comment named in the form by id or link, or 404.
function commentId(f: URLSearchParams): string {
  const id = commentRef(field(f, 'comment'));
  if (!id) throw missing();
  return id;
}

async function appealAction(c: Ctx, outcome: 'overturn' | 'uphold'): Promise<Done> {
  const id = commentId(c.form);
  const r = await decideAppeal(c.tx, c.admin, id, outcome, c.now, linkBase(process.env));
  if (r.status === 'not_found') throw missing();
  if (r.status === 'decided') throw new ActionError(409, 'wrong_status');
  const code = outcome === 'overturn' ? 'comments_appeal_overturned' : 'comments_appeal_upheld';
  const cleared = r.status === 'done' ? r.cleared : undefined;
  return { code, target: `comment:${id}`, detail: { outcome, closed: r.status, ...(cleared ? { cleared } : {}) }, mail: r.status === 'done' ? r.mail : undefined };
}

// in_review -> scheduled, never from draft (where failed gates wait) and never for excluded content. The slot is the
// agent's own future publish time if it gave one, else the world's next free slot, chosen under the world's slot
// lock (an item held back to review keeps no stale past time). Shared by item.approve (never a contributed item) and
// contribution.approve, which locks the contribution first and marks it approved itself (contribution before item).
async function approveItem({ tx, admin, now }: Ctx, id: string): Promise<Date> {
  const item = await lockItem(tx, id, ['in_review']);
  if (item.risk_tier === 'excluded') throw new ActionError(409, 'excluded');
  await lockWorldSlots(tx, item.world_id);
  const current = item.publish_at;
  const publishAt = current && current.getTime() > now.getTime() ? current : await nextSlot(tx, item.world_id, now);
  await transitionTx(tx, id, 'scheduled', admin.email, 'approved in admin', { by: admin.email });
  await tx.query('UPDATE items SET publish_at = $2 WHERE id = $1', [id, publishAt.toISOString()]);
  return publishAt;
}

// Contributions (plan 8): request changes or reject with the owner's note, emailed to the contributor after commit.
async function contributionDecision(c: Ctx, decision: 'request_changes' | 'reject'): Promise<Done> {
  const id = itemId(c.form);
  const version = text(c.form, 'version', 64);
  const note = text(c.form, decision === 'reject' ? 'reason' : 'notes', 500);
  const r = await ownerDecision(c.tx, c.admin, id, decision, note, linkBase(process.env), version);
  if (r.status === 'changed') throw new ActionError(409, 'changed');
  if (r.status !== 'done') throw r.status === 'not_found' ? missing() : new ActionError(409, 'wrong_status');
  const code = decision === 'reject' ? 'contribution_rejected' : 'contribution_changes_requested';
  return { code, target: `contribution:${id}`, mail: r.mail };
}

const ITEM_PATH = /^\/?([a-z0-9-]{2,30})\/([a-z0-9-]{1,80})\/?$/;
const ITEM_SWITCH: Record<string, boolean | null> = { on: true, off: false, inherit: null };

const handlers: Record<string, Handler> = {
  // A contributed item is approved only from Contributions, bound to the version the owner reviewed (plan 8 review M1).
  async 'item.approve'(c) {
    const id = itemId(c.form);
    if (await isContributed(c.tx, id)) throw new ActionError(409, 'contributed');
    const publishAt = await approveItem(c, id);
    return { code: 'approved', target: id, detail: { publishAt: publishAt.toISOString() } };
  },

  // A contributed item is rejected from Contributions, where the owner gives the reason the contributor is emailed.
  async 'item.reject'({ tx, admin, form }) {
    const id = itemId(form);
    await lockItem(tx, id, ['in_review']);
    if (await isContributed(tx, id)) throw new ActionError(409, 'contributed');
    const reason = field(form, 'reason').slice(0, 500) || 'rejected in admin';
    await transitionTx(tx, id, 'rejected', admin.email, reason);
    return { code: 'rejected', target: id, detail: { reason } };
  },

  async 'item.unpublish'({ tx, admin, form }) {
    const id = itemId(form);
    await lockItem(tx, id, ['published', 'scheduled']);
    await transitionTx(tx, id, 'archived', admin.email, 'unpublished in admin');
    return { code: 'unpublished', target: id };
  },

  // Text corrections are allowed in any status: they change no status and are kept as a revision.
  async 'item.edit'({ tx, admin, form }) {
    const id = itemId(form);
    const title = text(form, 'title', 140);
    const summary = text(form, 'summary', 300);
    const reason = text(form, 'reason', 200);
    if (!(await updateText(tx, id, { title, summary }, admin.email, reason))) throw missing();
    return { code: 'saved', target: id, detail: { title, summary, reason } };
  },

  // The owner attaches (or, with an empty link, removes) a YouTube video. Never on Kids content; the owner confirms the
  // video has captions (video never ships without them).
  async 'item.video'({ tx, form }) {
    const id = itemId(form);
    const reason = text(form, 'reason', 200);
    const url = field(form, 'url');
    const r = await tx.query<{ audience: string; world: string }>(
      'SELECT i.audience, w.slug AS world FROM items i JOIN worlds w ON w.id = i.world_id WHERE i.id = $1 FOR UPDATE OF i',
      [id],
    );
    const item = r.rows[0];
    if (!item) throw missing();
    let videoId: string | null = null;
    if (url) {
      videoId = parseYouTubeId(url);
      if (!videoId || form.get('captions') !== 'yes' || item.audience === 'kids' || item.world === 'kids') throw bad();
    }
    await tx.query('UPDATE items SET video_youtube_id = $2 WHERE id = $1', [id, videoId]);
    return { code: 'saved', target: id, detail: { video: videoId, reason } };
  },

  // An owner-written article goes live at once. In the Kids world it is Kids content; the owner is its approver.
  async 'item.create'({ tx, admin, form }) {
    const world = await worldBySlug(tx, field(form, 'world'));
    const slug = field(form, 'slug');
    if (!SLUG.test(slug)) throw bad();
    const title = text(form, 'title', 140);
    const summary = text(form, 'summary', 300);
    const paragraphs = text(form, 'body', 20_000).split(/\r?\n\s*\r?\n/).map((p) => p.trim()).filter(Boolean);
    const kids = world.slug === 'kids';
    const audience = kids ? 'kids' : field(form, 'audience');
    if (!['kids', 'all', 'adults'].includes(audience)) throw bad();
    const kidsTier = kids || audience === 'kids';
    const item = await insertItem(tx, {
      worldId: world.id, kind: 'article', slug, title, summary, audience: audience as 'kids' | 'all' | 'adults',
      body: { sections: [{ heading: title, paragraphs }] }, status: 'scheduled', publishAt: new Date(),
      createdBy: admin.email, riskTier: kidsTier ? 'kids' : 'reflective', approvedBy: admin.email,
      image: { origin: 'template' }, qualityReport: { decision: 'written and approved by the owner in admin' },
    });
    await transitionTx(tx, item.id, 'published', admin.email, 'published from admin');
    return { code: 'published', target: item.id, detail: { world: world.slug, slug } };
  },

  async 'report.close'({ tx, form }) {
    const id = intId(form);
    await one(tx, "UPDATE problem_reports SET status = 'fixed' WHERE id = $1 AND status = 'pending'", [id]);
    return { code: 'report_closed', target: `report:${id}` };
  },

  async 'world.create'({ tx, form }) {
    const slug = field(form, 'slug');
    if (!WORLD_SLUG.test(slug)) throw bad();
    if (RESERVED_WORLD_SLUGS.includes(slug)) throw new ActionError(400, 'reserved_slug');
    const name = text(form, 'name', 60);
    const exists = await tx.query('SELECT 1 FROM worlds WHERE slug = $1', [slug]);
    if (exists.rows.length) throw new ActionError(400, 'exists');
    // New worlds start disabled (nothing shows until the owner enables them) and in review mode.
    await tx.query(
      "INSERT INTO worlds (slug, name, sort, enabled, approval_mode) VALUES ($1, $2, (SELECT COALESCE(max(sort), 0) + 1 FROM worlds), false, 'review')",
      [slug, name],
    );
    return { code: 'world_created', target: `world:${slug}`, detail: { name } };
  },

  async 'world.update'({ tx, form }) {
    const slug = field(form, 'slug');
    const name = text(form, 'name', 60);
    const promise = text(form, 'promise', 120, 0);
    const description = text(form, 'description', 500, 0);
    await one(tx, 'UPDATE worlds SET name = $2, promise = $3, description = $4 WHERE slug = $1', [slug, name, promise, description]);
    return { code: 'world_saved', target: `world:${slug}`, detail: { name, promise, description } };
  },

  async 'world.enabled'({ tx, form }) {
    const slug = field(form, 'slug');
    const enabled = flag(form, 'enabled');
    await one(tx, 'UPDATE worlds SET enabled = $2 WHERE slug = $1', [slug, enabled]);
    return { code: enabled ? 'world_enabled' : 'world_disabled', target: `world:${slug}`, detail: { enabled } };
  },

  async 'world.mode'({ tx, form }) {
    const slug = field(form, 'slug');
    const mode = field(form, 'mode');
    if (mode !== 'auto' && mode !== 'review') throw bad();
    if (slug === 'kids' && mode === 'auto') throw new ActionError(409, 'kids_review');
    await one(tx, 'UPDATE worlds SET approval_mode = $2 WHERE slug = $1', [slug, mode]);
    return { code: 'world_mode', target: `world:${slug}`, detail: { mode } };
  },

  async 'topic.create'({ tx, form }) {
    const slug = field(form, 'slug');
    if (!SLUG.test(slug)) throw bad();
    const name = text(form, 'name', 60);
    await tx.query('INSERT INTO topics (slug, name) VALUES ($1, $2)', [slug, name]);
    return { code: 'topic_added', target: `topic:${slug}`, detail: { name } };
  },

  async 'topic.rename'({ tx, form }) {
    const slug = field(form, 'slug');
    const name = text(form, 'name', 60);
    await one(tx, 'UPDATE topics SET name = $2 WHERE slug = $1', [slug, name]);
    return { code: 'topic_renamed', target: `topic:${slug}`, detail: { name } };
  },

  // One row per week, keyed by its Monday: a re-post for the same week replaces it.
  async 'ops.log_hours'({ tx, form }) {
    const date = field(form, 'week_start');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) throw bad();
    const hoursText = field(form, 'hours');
    if (!/^\d{1,2}(\.\d)?$/.test(hoursText) || Number(hoursText) > 80) throw bad();
    const note = text(form, 'note', 200, 0) || null;
    const week = (
      await tx.query<{ w: string }>(
        `INSERT INTO operating_hours (week_start, hours, note) VALUES (date_trunc('week', $1::date)::date, $2, $3)
         ON CONFLICT (week_start) DO UPDATE SET hours = EXCLUDED.hours, note = EXCLUDED.note, logged_at = now()
         RETURNING to_char(week_start, 'YYYY-MM-DD') AS w`,
        [date, hoursText, note],
      )
    ).rows[0].w;
    return { code: 'hours_logged', target: `week:${week}`, detail: { hours: Number(hoursText) } };
  },

  // Points a circle member earns per correct set answer (plan 4C): a whole number 0 to 100; scores read it on every view.
  async 'scoring.set_points'({ tx, form }) {
    const raw = field(form, 'points');
    if (!/^(0|[1-9]\d{0,2})$/.test(raw) || Number(raw) > 100) throw bad();
    const points = Number(raw);
    await tx.query(
      `INSERT INTO site_settings (key, value) VALUES ('points_correct', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [String(points)],
    );
    return { code: 'points_saved', target: 'setting:points_correct', detail: { points } };
  },

  // Circle moderation (plan 4D): hiding makes the circle invisible to its members at once (404 pages, out of lists and
  // mail); nothing is deleted, and restoring brings it back. Handling marks its open reports as dealt with.
  async 'circle.hide'({ tx, form, now }) {
    const id = itemId(form);
    await one(tx, 'UPDATE circles SET hidden_at = $2 WHERE id = $1 AND hidden_at IS NULL', [id, now.toISOString()]);
    return { code: 'circle_hidden', target: `circle:${id}` };
  },

  async 'circle.restore'({ tx, form }) {
    const id = itemId(form);
    await one(tx, 'UPDATE circles SET hidden_at = NULL WHERE id = $1 AND hidden_at IS NOT NULL', [id]);
    return { code: 'circle_restored', target: `circle:${id}` };
  },

  async 'circle.reports_handled'({ tx, form, now }) {
    const id = itemId(form);
    const r = await tx.query('UPDATE circle_reports SET handled_at = $2 WHERE circle_id = $1 AND handled_at IS NULL', [
      id,
      now.toISOString(),
    ]);
    if (!r.rowCount) throw missing();
    return { code: 'circle_reports_handled', target: `circle:${id}`, detail: { reports: r.rowCount } };
  },

  // Comment switches (plan 7A). Kids never carries comments, so its world and items are refused whatever is asked.
  async 'comments.world_toggle'({ tx, form }) {
    const slug = field(form, 'slug');
    const enabled = flag(form, 'enabled');
    if (slug === 'kids') throw new ActionError(409, 'kids_comments');
    await one(tx, 'UPDATE worlds SET comments_enabled = $2 WHERE slug = $1', [slug, enabled]);
    return { code: enabled ? 'comments_world_on' : 'comments_world_off', target: `world:${slug}`, detail: { enabled } };
  },

  // An item by its path (/world/slug/): on, off, or inherit the world's switch.
  async 'comments.item_toggle'({ tx, form }) {
    const m = ITEM_PATH.exec(field(form, 'item'));
    const value = field(form, 'value');
    if (!m || !Object.hasOwn(ITEM_SWITCH, value)) throw bad();
    const r = await tx.query<{ id: string; kids: boolean }>(
      `SELECT i.id, (w.slug = 'kids' OR i.audience = 'kids' OR i.risk_tier = 'kids') AS kids
       FROM items i JOIN worlds w ON w.id = i.world_id WHERE w.slug = $1 AND i.slug = $2 AND i.locale = 'en' FOR UPDATE OF i`,
      [m[1], m[2]],
    );
    const item = r.rows[0];
    if (!item) throw missing();
    if (item.kids) throw new ActionError(409, 'kids_comments');
    await tx.query('UPDATE items SET comments_enabled = $2 WHERE id = $1', [item.id, ITEM_SWITCH[value]]);
    return { code: 'comments_item_saved', target: item.id, detail: { comments: value } };
  },

  // Trust by one of the account's comments; the audit row names the comment, never the account or its email.
  async 'comments.trust_set'({ tx, form }) {
    const level = field(form, 'level');
    if (level !== '0' && level !== '1') throw bad();
    const { comment, accountId } = await commentAccount(tx, form);
    if (!(await setTrust(tx, accountId, { level: level === '1' ? 1 : 0 }))) throw missing();
    return { code: 'comments_trust_saved', target: `comment:${comment}`, detail: { level: Number(level) } };
  },

  async 'comments.ban'({ tx, form }) {
    const banned = flag(form, 'banned');
    const { comment, accountId } = await commentAccount(tx, form);
    if (!(await setTrust(tx, accountId, { banned }))) throw missing();
    return { code: banned ? 'comments_banned' : 'comments_unbanned', target: `comment:${comment}`, detail: { banned } };
  },

  'comments.appeal_overturn': (c) => appealAction(c, 'overturn'),
  'comments.appeal_uphold': (c) => appealAction(c, 'uphold'),

  // An escalated or urgently reported comment: publish it, or remove it (the author is emailed with an appeal link).
  async 'comments.escalation_resolve'({ tx, admin, form, now }) {
    const outcome = field(form, 'outcome');
    if (outcome !== 'publish' && outcome !== 'remove') throw bad();
    const reasonCode = field(form, 'code') || 'other';
    if (!isReasonCode(reasonCode)) throw bad();
    const id = commentId(form);
    const r = await resolveEscalation(tx, admin, id, outcome, now, process.env, reasonCode);
    if (r.status !== 'done') throw r.status === 'not_found' ? missing() : new ActionError(409, 'wrong_status');
    const code = outcome === 'publish' ? 'comments_escalation_published' : 'comments_escalation_removed';
    const detail = { outcome, status: r.newStatus, ...(outcome === 'remove' ? { code: reasonCode } : {}), ...(r.cleared ? { cleared: r.cleared } : {}) };
    return { code, target: `comment:${id}`, detail, mail: r.mail };
  },

  // A muted reporter, named only by one of their reports.
  async 'comments.report_reset'({ tx, form }) {
    const report = field(form, 'report');
    if (!(await resetReporter(tx, report))) throw missing();
    return { code: 'comments_reports_reset', target: `report:${report}` };
  },

  // Owner approval of a contribution: only from needs_owner, through the same scheduling path as item.approve.
  async 'contribution.approve'(c) {
    const id = itemId(c.form);
    const version = text(c.form, 'version', 64);
    const locked = await lockContribution(c.tx, id);
    if (!locked) throw missing();
    // The owner approves exactly what the page showed: a contribution changed since is refused (TOCTOU).
    if (locked.version !== version) throw new ActionError(409, 'changed');
    if (locked.state !== 'needs_owner' || !locked.item_id) throw new ActionError(409, 'wrong_status');
    if (locked.banned) throw new ActionError(409, 'contributor_banned');
    const publishAt = await approveItem(c, locked.item_id);
    await markApproved(c.tx, id);
    return { code: 'contribution_approved', target: `contribution:${id}`, detail: { publishAt: publishAt.toISOString() } };
  },
  'contribution.request_changes': (c) => contributionDecision(c, 'request_changes'),
  'contribution.reject': (c) => contributionDecision(c, 'reject'),

  // A contributor's proposed link, by their page id; shown on the contributor page once approved.
  async 'contribution.link_approve'({ tx, form }) {
    const slug = field(form, 'slug');
    const link = text(form, 'link', 200);
    if (!/^[a-z0-9]{10}$/.test(slug)) throw missing();
    const r = await approveLink(tx, slug, link);
    if (r === 'changed') throw new ActionError(409, 'changed');
    if (r === 'not_found') throw missing();
    return { code: 'contribution_link_approved', target: `contributor:${slug}` };
  },

  // Sponsorship (plan 6): the confirmation is recorded in the audit row; clicks are never written by an action.
  async 'sponsor.create'({ tx, form, now }) {
    const r = await createSponsor(tx, form, now);
    if (!r.ok) throw new ActionError(400, r.reason === 'category' ? 'sponsor_category_taken' : 'sponsor_rules');
    const { id, name, category } = r.value;
    return { code: 'sponsor_created', target: `sponsor:${id}`, detail: { name, category, confirmed: true } };
  },

  async 'sponsorship.attach'({ tx, form }) {
    const r = await attachSponsorship(tx, form);
    if (!r.ok) throw r.reason === 'missing' ? missing() : r.reason === 'target' ? new ActionError(400, 'sponsor_target') : bad();
    const { id, sponsorId, target, targetRef, kind, startsOn, endsOn } = r.value;
    return { code: 'sponsorship_attached', target: `sponsorship:${id}`, detail: { sponsorId, target, targetRef, kind, startsOn, endsOn } };
  },

  async 'sponsorship.end'({ tx, form, now }) {
    const id = intId(form);
    if (!(await endSponsorship(tx, id, now))) throw missing();
    return { code: 'sponsorship_ended', target: `sponsorship:${id}` };
  },

  async 'agent.create'({ tx, form }) {
    const name = field(form, 'name');
    if (!AGENT_NAME.test(name)) throw bad();
    const world = field(form, 'world') || null;
    // A moderation agent (plan 7B) works on comments only, a reviewer agent (plan 8 review H1) on contribution reviews
    // only, a promoter agent (plan 5A) on social post copy only; none is ever in a world.
    const role = field(form, 'role') || 'content';
    if (!['content', 'moderation', 'reviewer', 'promoter', 'deals-reader', 'deals-submitter'].includes(role) || (role !== 'content' && world)) throw bad();
    if (world) await worldBySlug(tx, world);
    const taken = await tx.query('SELECT 1 FROM agents WHERE name = $1', [name]);
    if (taken.rows.length) throw new ActionError(409, 'exists');
    const { id, key } = await createAgent(tx, name, world, role as AgentRole);
    return { code: 'agent_created', target: `agent:${id}`, detail: { name, world, role }, secret: key };
  },

  // A new prefix and hash replace the old ones, so the old key stops working at once.
  async 'agent.rotate'({ tx, form }) {
    const id = intId(form);
    const { key, prefix, hash } = generateKey();
    await one(tx, 'UPDATE agents SET key_prefix = $2, key_hash = $3, key_rotated_at = now() WHERE id = $1', [id, prefix, hash]);
    return { code: 'agent_rotated', target: `agent:${id}`, secret: key };
  },

  async 'agent.enabled'({ tx, form }) {
    const id = intId(form);
    const enabled = flag(form, 'enabled');
    await one(tx, 'UPDATE agents SET enabled = $2 WHERE id = $1', [id, enabled]);
    return { code: enabled ? 'agent_enabled' : 'agent_revoked', target: `agent:${id}`, detail: { enabled } };
  },
};

Object.assign(handlers, socialHandlers((status, code) => new ActionError(status, code)));
Object.assign(handlers, videoHandlers((status, code) => new ActionError(status, code)));
Object.assign(handlers, promoHandlers((status, code) => new ActionError(status, code)));
Object.assign(handlers, requestHandlers((status, code) => new ActionError(status, code)));
Object.assign(handlers, reportHandlers((status, code) => new ActionError(status, code)));
Object.assign(handlers, dealHandlers((status, code) => new ActionError(status, code)));

export const actionNames = Object.keys(handlers);

const failure = (status: 400 | 404 | 409, code: ErrorCode): AdminActionResult => ({ ok: false, status, code, message: ERRORS[code] });

function asResult(err: unknown, actionName?: string): AdminActionResult {
  if (err instanceof ActionError) return failure(err.status, err.code);
  if (err instanceof NotFoundError) return failure(404, 'not_found');
  if (err instanceof IllegalTransitionError) return failure(409, 'wrong_status');
  if (err instanceof ApprovalRequiredError) return failure(409, 'needs_approval');
  const code = (err as { code?: string }).code;
  // A promo draw that loses a concurrent-draw race hits the promo_draws unique constraint; name it properly.
  if (code === '23505') return failure(409, actionName === 'promo.draw' ? 'promo_already_drawn' : 'exists');
  if (code === '23514') return failure(409, 'safety_rule');
  throw err;
}

async function sendAfter(send: (m: EmailMessage) => Promise<unknown>, mail: EmailMessage | undefined): Promise<void> {
  if (!mail) return;
  try {
    await send(mail);
  } catch (err) {
    console.error('admin action email not sent:', (err as Error)?.name);
  }
}

// With comments switched off (ACCOUNTS_ENABLED or COMMENTS_ENABLED unset), every comments.* action is unknown.
// With contributors switched off, every contribution.* action is unknown too; with sponsorship off, every sponsor action;
// with SOCIAL_ENABLED off, every social.* and video.* action (plans 5A, 5B).
const available = (name: string) =>
  Object.hasOwn(handlers, name) &&
  (!name.startsWith('comments.') || commentsEnabled()) &&
  (!name.startsWith('contribution.') || contributorsEnabled()) &&
  (!name.startsWith('sponsor') || sponsorshipEnabled()) &&
  (!name.startsWith('social.') || socialEnabled()) &&
  (!name.startsWith('video.') || socialEnabled()) &&
  (!name.startsWith('promo.') || promosEnabled());

export async function runAction(
  db: Db,
  admin: { email: string },
  name: string,
  form: URLSearchParams,
  now: Date = new Date(),
  send: (m: EmailMessage) => Promise<unknown> = (m) => sendEmail(m),
): Promise<AdminActionResult> {
  if (!available(name)) return failure(400, 'unknown_action');
  const handler = handlers[name];
  let mail: EmailMessage | undefined;
  try {
    // One retry on a deadlock (plan 8 review L5), as the agent moderation path: owner and agent decisions lock the same
    // trust rows; PostgreSQL aborts one and the whole transaction is rerun (nothing was committed or sent).
    const result = await withRetry(() => db.transaction(async (tx) => {
      const done = await handler({ tx, admin, form, now });
      await audit(tx, admin.email, name, done.target, done.detail ?? {});
      mail = done.mail;
      return { ok: true as const, code: done.code, message: DONE[done.code], ...(done.secret ? { secret: done.secret } : {}) };
    }));
    await sendAfter(send, mail);
    return result;
  } catch (err) {
    return asResult(err, name);
  }
}
