import { renderHeader } from '../components/header.js';

export function renderLegalScreen(mode = 'privacy') {
  const isPrivacy = mode !== 'terms';
  const title = isPrivacy ? 'Privacy Policy (Draft)' : 'Terms of Service (Draft)';

  return `
    <div class="min-h-screen bg-surface flex flex-col font-body text-slate-800 pb-16">
      ${renderHeader('Legal', title)}

      <main class="flex-1 w-full max-w-3xl mx-auto px-4 pt-20 pb-12 flex flex-col gap-5 fade-in">
        <div class="flex items-center justify-between gap-3 border-b border-slate-200 pb-3">
          <div class="flex items-center gap-2.5">
            <button type="button" id="legal-back-btn" data-scriptora-back="true" data-back-fallback="/workspace" class="w-8 h-8 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center cursor-pointer" aria-label="Back">
              <span class="material-symbols-outlined text-[18px]">arrow_back</span>
            </button>
            <div>
              <h1 class="font-heading font-bold text-xl sm:text-2xl text-slate-900">${title}</h1>
              <p class="text-xs text-slate-500">Product-facing draft requiring owner/legal review before commercial release.</p>
            </div>
          </div>
          <div class="flex items-center gap-2 text-xs font-semibold">
            <a href="/privacy" class="px-2.5 py-1.5 rounded-lg no-underline ${isPrivacy ? 'bg-blue-600 text-white' : 'bg-white border border-slate-200 text-slate-700'}">Privacy</a>
            <a href="/terms" class="px-2.5 py-1.5 rounded-lg no-underline ${!isPrivacy ? 'bg-blue-600 text-white' : 'bg-white border border-slate-200 text-slate-700'}">Terms</a>
          </div>
        </div>

        <div class="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 text-xs text-amber-900 leading-relaxed">
          <strong>Notice:</strong> Bracketed fields (<code>[OWNER TO PROVIDE: ...]</code>) must be completed and reviewed by the application operator / legal counsel prior to public commercial launch.
        </div>

        ${isPrivacy ? `
          <article class="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs flex flex-col gap-4 text-xs sm:text-sm text-slate-700 leading-relaxed">
            <section>
              <h2 class="font-heading font-bold text-base text-slate-900 mb-1">1. Operator &amp; Contact</h2>
              <p>Operator: <strong>[OWNER TO PROVIDE: Legal Entity / Operator Name]</strong>, <strong>[OWNER TO PROVIDE: Business Address]</strong>. Privacy requests: <strong>[OWNER TO PROVIDE: Privacy Contact Email]</strong>.</p>
            </section>
            <section>
              <h2 class="font-heading font-bold text-base text-slate-900 mb-1">2. Information Collected &amp; Stored</h2>
              <ul class="list-disc pl-5 space-y-1">
                <li><strong>Account Data:</strong> Name, email address, authentication provider identifiers (email/password hash, Google OAuth, or Firebase Auth), and user preferences.</li>
                <li><strong>User Content:</strong> Screenplay drafts, scene structures, Beat Sheets &amp; Index Cards, production breakdowns, call sheets, schedules, and storyboard metadata you create.</li>
                <li><strong>Local Browser Storage:</strong> Offline drafts, sync queues, and deletion tombstones stored locally in browser IndexedDB and <code>localStorage</code>.</li>
              </ul>
            </section>
            <section>
              <h2 class="font-heading font-bold text-base text-slate-900 mb-1">3. Hosting, Synchronization &amp; Security</h2>
              <p>SCRIPTORA's frontend is hosted on GitHub Pages and its API backend is hosted on Render with durable persistence on PostgreSQL / Supabase Storage. Authentication uses signed HS256 JWT sessions with owner-scoped access controls.</p>
              <p class="mt-1"><strong>Encryption Scope &amp; Limitations:</strong> Optional client-side End-to-End Encryption (E2EE) is consent-gated per screenplay. When enabled, screenplay bodies encrypted with your key remain unreadable without that key; however, project metadata (titles, collaborator lists, timestamps) and any content submitted to server-side deterministic/export endpoints without E2EE remain accessible to backend services.</p>
            </section>
            <section>
              <h2 class="font-heading font-bold text-base text-slate-900 mb-1">4. Retention, Access &amp; Deletion</h2>
              <p>Retention period: <strong>[OWNER TO PROVIDE: Retention Period]</strong>. You may export your screenplays/breakdowns (PDF/CSV/JSON) or delete your account and associated script records from Profile settings.</p>
            </section>
          </article>
        ` : `
          <article class="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs flex flex-col gap-4 text-xs sm:text-sm text-slate-700 leading-relaxed">
            <section>
              <h2 class="font-heading font-bold text-base text-slate-900 mb-1">1. Operator &amp; Acceptance</h2>
              <p>Service provided by <strong>[OWNER TO PROVIDE: Legal Entity / Operator Name]</strong>. Contact: <strong>[OWNER TO PROVIDE: Support / Legal Contact Email]</strong>. Governing law: <strong>[OWNER TO PROVIDE: Jurisdiction]</strong>.</p>
            </section>
            <section>
              <h2 class="font-heading font-bold text-base text-slate-900 mb-1">2. User Content &amp; Intellectual Property</h2>
              <p>You retain full ownership of all screenplays, beat sheets, and production materials you author or upload. You are responsible for ensuring you hold rights to any third-party scripts you import.</p>
            </section>
            <section>
              <h2 class="font-heading font-bold text-base text-slate-900 mb-1">3. Deterministic Intelligence &amp; Service Limitations</h2>
              <p>SCRIPTORA's built-in Intelligence features provide deterministic formatting checks, quantitative telemetry, and rule-based production extraction. They do not guarantee creative, commercial, or legal outcomes. Automated extraction items marked <em>Needs Review</em> require human verification before production use.</p>
            </section>
            <section>
              <h2 class="font-heading font-bold text-base text-slate-900 mb-1">4. Availability, Backups &amp; Acceptable Use</h2>
              <p>You agree not to abuse API rate limits, bypass access controls, or upload unlawful material. Maintain independent exports/backups of critical screenplays; service availability depends on underlying cloud hosting providers (GitHub Pages, Render, Supabase).</p>
            </section>
          </article>
        `}
      </main>
    </div>
  `;
}

export function attachLegalEvents(navigate) {
  const backBtn = document.getElementById('legal-back-btn');
  if (backBtn) {
    backBtn.onclick = () => {
      if (window.scriptoraRouter) window.scriptoraRouter.back('/workspace');
      else navigate('/workspace');
    };
  }
}
