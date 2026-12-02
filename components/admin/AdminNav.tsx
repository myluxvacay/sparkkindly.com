import Link from 'next/link';
import { commentsEnabled, contributorsEnabled, promosEnabled, socialEnabled, sponsorshipEnabled } from '@/lib/config';
import ActionForm from './ActionForm';

const LINKS: [string, string][] = [
  ['/admin/', 'Queue'],
  ['/admin/items/', 'Items'],
  ['/admin/reports/', 'Reports'],
  ['/admin/worlds/', 'Worlds'],
  ['/admin/topics/', 'Topics'],
  ['/admin/agents/', 'Agents'],
  ['/admin/runs/', 'Runs'],
  ['/admin/digest/', 'Digest'],
  ['/admin/publishing/', 'Publishing'],
  ['/admin/circles/', 'Circles'],
  ['/admin/pilot/', 'Pilot'],
  ['/admin/requests/', 'Requests'],
  ['/admin/deals/', 'Deals'],
];

export default function AdminNav({ email, csrf }: { email: string; csrf: string }) {
  // The comments page exists only with comments switched on (plan 7A), contributions only with contributors on (plan 8).
  const links: [string, string][] = [
    ...LINKS,
    ...(commentsEnabled() ? ([['/admin/comments/', 'Comments']] as [string, string][]) : []),
    ...(contributorsEnabled() ? ([['/admin/contributions/', 'Contributions']] as [string, string][]) : []),
    ...(sponsorshipEnabled() ? ([['/admin/sponsors/', 'Sponsors']] as [string, string][]) : []),
    ...(socialEnabled() ? ([['/admin/social/', 'Social'], ['/admin/social/videos/', 'Videos']] as [string, string][]) : []),
    ...(promosEnabled() ? ([['/admin/promos/', 'Promotions']] as [string, string][]) : []),
  ];
  return (
    <nav aria-label="Admin" className="admin-nav">
      <ul>
        {links.map(([href, label]) => (
          <li key={href}>
            <Link href={href}>{label}</Link>
          </li>
        ))}
      </ul>
      <p className="muted">
        Signed in as {email}.{' '}
        <ActionForm csrf={csrf} action="session.end" returnTo="/admin/sign-in/" label="Sign out" plain />
      </p>
    </nav>
  );
}
