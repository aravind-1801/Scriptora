import { renderHeader } from '../components/header.js';
import { renderBottomNav } from '../components/bottomNav.js';
import { store } from '../state/store.js';
import * as api from '../services/api.js';
import { isLocalMode } from '../services/dataMode.js';
import * as localRepo from '../services/localRepository.js';
import { promptAIConsentForEncryptedScript } from '../services/crypto.js';
import { sendAiChatMessage, deleteAiConversation } from '../services/aiChatClient.js';
import { ensureUnifiedAiConsent } from '../services/intelligenceRagClient.js';

// AI Chat Screen (Universal Natural-Language Assistant)
// Full-screen conversational interaction anchored immediately above bottom navigation

export function renderAiChatScreen() {
  const scripts = store.state.scripts || [];
  const activeScriptId = store.state.selectedScriptId || scripts[0]?.id || null;
  const script = scripts.find(s => s.id === activeScriptId) || {
    title: 'Workspace Assistant',
    draft: 'Draft 1.0'
  };

  return `
    <div class="fixed inset-0 bg-surface flex flex-col font-body text-slate-800 select-none overflow-hidden">
      <!-- Standard Header (Fixed Top) -->
      ${renderHeader('AI Chat', 'Universal Assistant')}

      <!-- Main Conversation Screen: fills space between Header (56px) and Bottom Nav (56px) -->
      <main class="flex-1 flex flex-col w-full max-w-2xl lg:max-w-[1120px] mx-auto pt-14 pb-16 overflow-hidden relative fade-in">
        
        <!-- Compact, Unobtrusive Context Indicator Bar with Back Button -->
        <div class="px-3 sm:px-4 py-1.5 border-b border-slate-200/60 bg-surface/90 backdrop-blur-xs flex items-center justify-between text-xs shrink-0 z-10">
          <div class="flex items-center gap-1.5 text-slate-500 text-[11px] min-w-0">
            <button id="chat-back-btn" data-scriptora-back="true" data-back-fallback="/workspace" class="w-6 h-6 -ml-1 rounded-lg hover:bg-slate-200/70 text-slate-600 hover:text-slate-900 flex items-center justify-center shrink-0 cursor-pointer transition-colors" aria-label="Back" title="Back">
              <span class="material-symbols-outlined text-[16px]">arrow_back</span>
            </button>
            <span class="material-symbols-outlined text-[15px] text-blue-600 shrink-0">movie_creation</span>
            <span class="truncate">Screenplay: <strong class="text-slate-800 font-semibold">${script.title}</strong> <span class="text-slate-400">(${script.draft})</span></span>
          </div>
          <button id="btn-clear-chat" class="text-slate-400 hover:text-slate-600 text-[11px] shrink-0 font-medium transition-colors" title="Clear conversation history">
            Clear
          </button>
        </div>

        <!-- Chat Messages Scroll Area (Fills space, scrolls smoothly behind composer) -->
        <div id="chat-messages-container" class="flex-1 overflow-y-auto px-4 py-3 flex flex-col gap-3 overscroll-contain">
          
          <!-- Welcome Assistant Message -->
          <div class="flex items-start gap-2.5 max-w-[88%]">
            <div class="w-7 h-7 rounded-lg bg-blue-600 text-white flex items-center justify-center shrink-0 shadow-2xs mt-0.5">
              <span class="material-symbols-outlined text-[16px]">chat_bubble_outline</span>
            </div>
            <div class="bg-white rounded-2xl rounded-tl-xs border border-slate-200/90 p-3.5 shadow-2xs flex flex-col gap-1 text-xs text-slate-700 leading-relaxed">
              <div class="flex items-center justify-between gap-4 font-semibold text-slate-900 text-[11px]">
                <span>Scriptora Universal AI</span>
                <span class="text-slate-400 font-normal text-[10px]">Now</span>
              </div>
              <p>
                Hello${store.state.currentUser?.name ? ` ${store.state.currentUser.name}` : ''}. I am your universal natural-language assistant across <strong>Screenplay Writing</strong>, <strong>Narrative Intelligence</strong>, and <strong>Pre-Production Planning</strong>.
              </p>
              <p class="text-slate-500 text-[11px]">
                Ask me to review scenes, develop story beats, extract practical production elements, outline call sheets, or check screenplay formatting standards.
              </p>
            </div>
          </div>

        </div>

        <!-- Message Composer Section: Anchored at Bottom, immediately above bottom nav -->
        <div class="shrink-0 px-3 pt-2 pb-2 bg-surface/95 backdrop-blur-md border-t border-slate-200/70 z-20 flex flex-col gap-1.5">
          
          <!-- Quick Prompt Chips -->
          <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5" id="chat-prompt-chips">
            <button class="chat-chip px-2.5 py-1 rounded-full bg-white border border-slate-200/90 text-slate-600 hover:border-blue-300 hover:text-blue-700 active:scale-95 text-[11px] font-medium shrink-0 shadow-2xs transition-all whitespace-nowrap" data-prompt="Review the pacing and dramatic tension of my screenplay.">
              Review Pacing
            </button>
            <button class="chat-chip px-2.5 py-1 rounded-full bg-white border border-slate-200/90 text-slate-600 hover:border-blue-300 hover:text-blue-700 active:scale-95 text-[11px] font-medium shrink-0 shadow-2xs transition-all whitespace-nowrap" data-prompt="What are the essential practical production elements to track?">
              Production Elements
            </button>
            <button class="chat-chip px-2.5 py-1 rounded-full bg-white border border-slate-200/90 text-slate-600 hover:border-blue-300 hover:text-blue-700 active:scale-95 text-[11px] font-medium shrink-0 shadow-2xs transition-all whitespace-nowrap" data-prompt="Outline a Call Sheet checklist for an exterior shoot day.">
              Call Sheet Checklist
            </button>
            <button class="chat-chip px-2.5 py-1 rounded-full bg-white border border-slate-200/90 text-slate-600 hover:border-blue-300 hover:text-blue-700 active:scale-95 text-[11px] font-medium shrink-0 shadow-2xs transition-all whitespace-nowrap" data-prompt="Suggest visual storyboard camera setups for a dramatic confrontation scene.">
              Storyboard Ideas
            </button>
          </div>

          <!-- Multiline Input Box & Send Button -->
          <div class="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-1 pl-3 flex items-end gap-2 focus-within:border-blue-500 focus-within:ring-1 focus-within:ring-blue-500 transition-all">
            <textarea
              id="chat-input"
              rows="1"
              placeholder="Ask about your screenplay, production planning, formatting..."
              class="bg-transparent text-xs text-slate-900 placeholder:text-slate-400 w-full focus:outline-none resize-none max-h-24 py-1.5 leading-relaxed"
            ></textarea>
            <button
              id="chat-send-btn"
              class="w-7 h-7 rounded-xl bg-blue-600 text-white flex items-center justify-center hover:bg-blue-700 active:scale-95 transition-all shadow-2xs shrink-0 mb-0.5"
              aria-label="Send message"
            >
              <span class="material-symbols-outlined text-[16px]">arrow_upward</span>
            </button>
          </div>

        </div>

      </main>

      <!-- Standard Bottom Nav with AI Chat active (Fixed Bottom) -->
      ${renderBottomNav('chat')}
    </div>
  `;
}

export function attachAiChatEvents(navigate) {
  const input = document.getElementById('chat-input');
  const sendBtn = document.getElementById('chat-send-btn');
  const container = document.getElementById('chat-messages-container');
  const clearBtn = document.getElementById('btn-clear-chat');
  const chatBackBtn = document.getElementById('chat-back-btn');
  const chips = document.querySelectorAll('.chat-chip');
  const scripts = store.state.scripts || [];
  const activeScriptId = store.state.selectedScriptId || scripts[0]?.id || null;

  if (chatBackBtn) {
    chatBackBtn.onclick = () => {
      if (window.scriptoraRouter) {
        window.scriptoraRouter.back('/workspace');
      } else {
        navigate('/workspace');
      }
    };
  }

  // Load saved history WITHOUT returning early (must always bind input/send handlers!)
  if (isLocalMode()) {
    try {
      const localHistory = localRepo.getCachedChatHistory() || [];
      if (Array.isArray(localHistory)) {
        localHistory.forEach(m => appendMessage(m.role, m.text, false));
      }
    } catch (_) {}
  } else {
    const saved = localStorage.getItem(api.getUserStorageKey('chat_history'));
    if (saved) {
      try {
        const messages = JSON.parse(saved);
        messages.forEach(m => appendMessage(m.role, m.text, false));
      } catch (_) {}
    }
  }

  // Auto-resize textarea as user types
  if (input) {
    input.addEventListener('input', () => {
      input.style.height = 'auto';
      input.style.height = Math.min(input.scrollHeight, 96) + 'px';
    });
  }

  function appendMessage(role, text, save = true) {
    if (!container) return;
    const isUser = role === 'user';
    const msgEl = document.createElement('div');
    msgEl.className = `flex items-start gap-2.5 max-w-[88%] ${isUser ? 'self-end flex-row-reverse' : ''}`;
    
    msgEl.innerHTML = `
      <div class="w-7 h-7 rounded-lg ${isUser ? 'bg-slate-800' : 'bg-blue-600'} text-white flex items-center justify-center shrink-0 shadow-2xs mt-0.5">
        <span class="material-symbols-outlined text-[15px]">${isUser ? 'person' : 'chat_bubble_outline'}</span>
      </div>
      <div class="${isUser ? 'bg-blue-600 text-white rounded-2xl rounded-tr-xs' : 'bg-white text-slate-700 border border-slate-200/90 rounded-2xl rounded-tl-xs'} p-3.5 shadow-2xs flex flex-col gap-1 text-xs leading-relaxed">
        <div class="flex items-center justify-between gap-4 font-semibold ${isUser ? 'text-blue-100' : 'text-slate-900'} text-[11px]">
          <span>${isUser ? 'You' : 'Scriptora Universal AI'}</span>
          <span class="${isUser ? 'text-blue-200' : 'text-slate-400'} font-normal text-[10px]">Now</span>
        </div>
        <div class="whitespace-pre-wrap">${text}</div>
      </div>
    `;

    container.appendChild(msgEl);
    container.scrollTop = container.scrollHeight;

    if (save) {
      if (isLocalMode()) {
        localRepo.appendChatMessage(role, text).catch(() => {});
      } else {
        try {
          const history = JSON.parse(localStorage.getItem(api.getUserStorageKey('chat_history')) || '[]');
          history.push({ role, text, timestamp: new Date().toISOString() });
          localStorage.setItem(api.getUserStorageKey('chat_history'), JSON.stringify(history.slice(-30)));
        } catch (_) {}
      }
    }
  }

  async function handleSend() {
    if (!input) return;
    const q = input.value.trim();
    if (!q) return;

    appendMessage('user', q, true);
    input.value = '';
    input.style.height = 'auto';

    // Temporary thinking indicator
    const thinkingEl = document.createElement('div');
    thinkingEl.className = 'flex items-center gap-2 text-xs text-slate-400 py-1 pl-9 italic';
    thinkingEl.innerHTML = `
      <span class="w-1.5 h-1.5 rounded-full bg-blue-600 animate-ping"></span>
      <span>Reviewing screenplay context & production model...</span>
    `;
    container.appendChild(thinkingEl);
    container.scrollTop = container.scrollHeight;

    try {
      // E2EE Privacy Boundary Consent Check
      try {
        const e2ee = await api.getE2EESettings(activeScriptId);
        if (e2ee?.enabled) {
          const script = store.state.scripts?.find(s => s.id === activeScriptId);
          const consented = await promptAIConsentForEncryptedScript(script?.title || 'Screenplay', 'Scriptora Universal AI');
          if (!consented) {
            thinkingEl.remove();
            appendMessage('assistant', 'AI intelligence processing was cancelled to preserve zero-knowledge local encryption boundary.');
            return;
          }
        }
      } catch (_) {}

      let replyText = '';
      if (isLocalMode()) {
        const localAns = await api.queryIntelligence(q, activeScriptId);
        replyText = localAns
          ? `Local-only Answer (deterministic — external AI requires a cloud-connected screenplay and consent):\n\n${localAns}`
          : 'Local-only mode: Select a screenplay to run deterministic local checks, or sign in to a cloud workspace for external AI reasoning.';
      } else {
        try {
          if (activeScriptId) {
            const activeSc = store.state.scripts?.find(s => s.id === activeScriptId) || null;
            const consent = await ensureUnifiedAiConsent({
              scriptId: activeScriptId,
              scriptTitle: activeSc?.title || 'this screenplay',
              isE2ee: Boolean(activeSc?.isE2ee || activeSc?.encrypted),
            });
            if (!consent.granted) {
              thinkingEl.remove();
              appendMessage(
                'assistant',
                consent.cancelled
                  ? 'AI authorization cancelled. No screenplay content was sent to an external provider.'
                  : 'Could not verify AI authorization right now. Please try again.'
              );
              return;
            }
          }
          const convKey = api.getUserStorageKey('active_ai_conversation_id');
          const activeConvId = localStorage.getItem(convKey) || null;
          const orch = await sendAiChatMessage({ message: q, scriptId: activeScriptId, conversationId: activeConvId });
          if (orch?.conversation_id) localStorage.setItem(convKey, orch.conversation_id);
          replyText = String(orch?.answer || '').trim();
          const ev = Array.isArray(orch?.evidence) ? orch.evidence : [];
          if (ev.length > 0) {
            replyText += `\n\nEvidence:\n${ev.slice(0, 3).map(e => `• Scene ${e.scene_number || '?'}: "${String(e.quote || '').slice(0, 100)}"`).join('\n')}`;
          }
          if (orch?.source_label === 'UNAVAILABLE' && !replyText) {
            replyText = 'AI Unavailable: External reasoning could not be completed right now.';
          }
        } catch (chatErr) {
          const fallback = await api.queryIntelligence(q, activeScriptId);
          const statusNote = chatErr?.status === 401
            ? 'Authentication required — please sign in again.'
            : 'External AI is currently unavailable.';
          replyText = fallback
            ? `Deterministic Fact (${statusNote} Showing local measured reply instead of LLM interpretation):\n\n${fallback}`
            : `AI Unavailable: ${statusNote}`;
        }
      }
      thinkingEl.remove();

      appendMessage('assistant', replyText || 'Select or create a screenplay in your Workspace so I can analyze your scenes and production plans.', true);
    } catch (err) {
      thinkingEl.remove();
      appendMessage('assistant', `I couldn't reach the intelligence service right now. Please select an active screenplay in your Workspace and try again.`, true);
    }
  }

  if (sendBtn) sendBtn.onclick = handleSend;
  if (input) {
    input.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleSend();
      }
    };
  }

  chips.forEach(chip => {
    chip.onclick = () => {
      const prompt = chip.getAttribute('data-prompt');
      if (input) {
        input.value = prompt;
        handleSend();
      }
    };
  });

  if (clearBtn) {
    clearBtn.onclick = () => {
      if (isLocalMode()) {
        localRepo.clearChatHistory().catch(() => {});
      } else {
        const convKey = api.getUserStorageKey('active_ai_conversation_id');
        const activeConvId = localStorage.getItem(convKey);
        if (activeConvId) deleteAiConversation(activeConvId).catch(() => {});
        localStorage.removeItem(convKey);
        localStorage.removeItem(api.getUserStorageKey('chat_history'));
      }
      container.innerHTML = `
        <div class="flex items-start gap-2.5 max-w-[88%]">
          <div class="w-7 h-7 rounded-lg bg-blue-600 text-white flex items-center justify-center shrink-0 shadow-2xs mt-0.5">
            <span class="material-symbols-outlined text-[16px]">chat_bubble_outline</span>
          </div>
          <div class="bg-white rounded-2xl rounded-tl-xs border border-slate-200/90 p-3.5 shadow-2xs flex flex-col gap-1 text-xs text-slate-700 leading-relaxed">
            <div class="flex items-center justify-between gap-4 font-semibold text-slate-900 text-[11px]">
              <span>Scriptora Universal AI</span>
              <span class="text-slate-400 font-normal text-[10px]">Now</span>
            </div>
            <p>Chat history cleared. How can I assist with your screenplay or production plans today?</p>
          </div>
        </div>
      `;
    };
  }
}
