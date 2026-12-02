import type { Metadata, Viewport } from 'next';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import '@fontsource/inter/latin-800.css';
import '@fontsource/playfair-display/latin-400.css';
import '@fontsource/playfair-display/latin-500.css';
import './globals.css';
import Header from '@/components/Header';
import Footer from '@/components/Footer';
import BandPicker from '@/components/BandPicker';
import BandControl from '@/components/BandControl';
import ServiceWorkerRegister from '@/components/pwa/ServiceWorkerRegister';
import Script from 'next/script';
import {cookies} from 'next/headers';
import {accountsEnabled,site} from '@/lib/config';
import {currentContext} from '@/lib/accounts/next';
import {ACCOUNT_COOKIE} from '@/lib/accounts/web';
import {navWorlds} from '@/lib/public/nav';
export const dynamic='force-dynamic';
export const viewport: Viewport = { themeColor: [{ media: '(prefers-color-scheme: light)', color: '#fffcf7' }, { media: '(prefers-color-scheme: dark)', color: '#1e1326' }] };
export const metadata:Metadata={metadataBase:new URL(site.url),icons:{icon:[{url:'/brand/icon-32.png',sizes:'32x32',type:'image/png'},{url:'/brand/icon-64.png',sizes:'64x64',type:'image/png'}],apple:[{url:'/icons/apple-touch-icon.png',sizes:'180x180',type:'image/png'}]},title:{default:'SparkKindly — Think sharp. Be kind.',template:'%s | SparkKindly'},description:'A little curiosity. A little connection. Play, learn and grow with SparkKindly.',...(site.published?{}:{robots:{index:false,follow:false}})};
export default async function RootLayout({children}:{children:React.ReactNode}){const accounts=accountsEnabled();
// The header shows the visitor's own state, not just the feature flag (user feedback, 17 Nov 2026): it used to
// receive only accountsEnabled(), so a signed-in member saw "Sign in" on every page, including their own account
// page. The session is read only when an account cookie is present, so anonymous traffic pays nothing for it,
// and a failed read falls back to the signed-out header rather than breaking the page. A child profile's
// "My Account" goes to /me/ (its own page), not the adult account area, which would only bounce it to the
// PIN gate. The two reads run together so the header never waits on the nav.
const session=async()=>{if(!accounts||!(await cookies()).get(ACCOUNT_COOKIE)?.value)return null;return currentContext().catch(()=>null);};
const [worlds,ctx]=await Promise.all([navWorlds(),session()]);
const signedIn=ctx!==null;const accountHref=ctx?.profile?'/me/':'/account/';
return <html lang="en" suppressHydrationWarning><body><script dangerouslySetInnerHTML={{__html:`(function(){try{var t=localStorage.getItem("sk-theme");if(t!=="light"&&t!=="dark"){t=window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"}document.documentElement.setAttribute("data-theme",t)}catch(e){}})();`}}/><a className="skip-link" href="#main">Skip to content</a><Header worlds={worlds} signIn={accounts} signedIn={signedIn} accountHref={accountHref}/><div className="band-strip" role="region" aria-label="Age band"><div className="band-strip-inner"><BandControl variant="top"/></div></div><noscript><style>{`.nav-more-btn{display:none}.nav-more-menu{display:flex;position:static;min-width:0;background:transparent;border:0;box-shadow:none;padding:0}.nav-worlds{flex-wrap:wrap}@media(max-width:800px){.main-nav{display:block;position:static}.menu-toggle{display:none}.main-nav .nav-quiz-mobile{display:none}.header-actions .nav-quiz{display:inline-flex}}`}</style></noscript><main id="main">{children}</main><Footer/><BandPicker/><ServiceWorkerRegister/><Script id="microsoft-clarity" strategy="afterInteractive">{`(function(c,l,a,r,i,t,y){c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);})(window,document,"clarity","script","zf7nz2fpcr");`}</Script>{!site.published&&<aside className="preview-notice" aria-label="Preview status">Development preview · The public website uses a separate production build.</aside>}</body></html>}
