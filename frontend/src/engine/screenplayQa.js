/**
 * SCRIPTORA — Deterministic Screenplay Telemetry Q&A & Factual Summary Builder
 *
 * Replaces static keyword stubs and artificial setTimeout generators with
 * transparent factual answers grounded in measured screenplay metrics,
 * pacing telemetry, P2 formatting lint results, and rule-based breakdown facts.
 */

export function buildDeterministicBrief(type, analysis, script = null) {
  const title = analysis?.script?.title || script?.title || 'Screenplay';
  const draft = analysis?.script?.draft || script?.draft || 'Draft 1.0';
  const metrics = analysis?.metrics || {};
  const telemetry = analysis?.telemetry || {};

  if (type === 'logline') {
    const userLogline = typeof script?.logline === 'string' ? script.logline.trim() : '';
    if (!metrics.totalWords) {
      return {
        source: userLogline ? 'user_saved' : 'deterministic_empty',
        aiGenerated: false,
        text: userLogline || `"${title}" (${draft}) has 0 authored words. Draft screenplay scenes in the Editor to compute deterministic premise & structural telemetry.`
      };
    }

    const topChars = (metrics.characterDialogueDistribution || []).slice(0, 3).map(c => c.name);
    const topLocs = (metrics.sceneHeadingDistribution?.topLocations || []).slice(0, 3).map(l => l.location);
    const factLine = `${title} (${draft}): ${metrics.totalScenes} scene${metrics.totalScenes === 1 ? '' : 's'} (~${analysis.script?.pages || 1} pages, ${metrics.totalWords} words)${topChars.length ? ` centered around speaking characters ${topChars.join(', ')}` : ''}${topLocs.length ? ` across locations including ${topLocs.join(', ')}` : ''}.`;

    if (userLogline && !/^Imported from /i.test(userLogline)) {
      return {
        source: 'user_saved_plus_telemetry',
        aiGenerated: false,
        text: `${userLogline}\n\n[Measured Draft Telemetry: ${factLine}]`
      };
    }

    return {
      source: 'deterministic_factual_brief',
      aiGenerated: false,
      text: `${factLine} (Generative creative logline rewriting is not active in Phase 5.2 deterministic mode.)`
    };
  }

  // Synopsis
  const userSynopsis = typeof script?.synopsis === 'string' ? script.synopsis.trim() : '';
  if (!metrics.totalWords) {
    return {
      source: userSynopsis ? 'user_saved' : 'deterministic_empty',
      aiGenerated: false,
      text: userSynopsis || `"${title}" contains no authored screenplay blocks yet. Add scenes in the Editor to build a scene-by-scene factual synopsis.`
    };
  }

  const scenesPreview = (metrics.sceneWordCounts || []).slice(0, 8).map(sc => {
    const castPart = sc.charactersPresent?.length ? ` [Cast: ${sc.charactersPresent.slice(0, 4).join(', ')}]` : '';
    return `Sc.${sc.sceneNumber} ${sc.slugline} (${sc.words}w${castPart})`;
  }).join(' → ');
  const remaining = Math.max(0, (metrics.totalScenes || 0) - 8);
  const tailNote = remaining > 0 ? ` (+${remaining} more scene${remaining === 1 ? '' : 's'})` : '';
  const statsBanner = `Measured Scope: ${metrics.totalScenes} scenes, ${metrics.totalWords} words (${metrics.dialogueWords || metrics.totalDialogueWords} dialogue / ${metrics.totalActionWords} action; D:A ${telemetry.dialogueToActionRatio}), ${metrics.uniqueCharacters} unique characters.`;

  const factualSynopsis = `${statsBanner}\nSequence: ${scenesPreview}${tailNote}.\n(Factual structural summary compiled deterministically from active scenes — generative prose AI is deferred until Phase 5.3.)`;

  return {
    source: userSynopsis ? 'user_saved_plus_telemetry' : 'deterministic_factual_synopsis',
    aiGenerated: false,
    text: userSynopsis ? `${userSynopsis}\n\n${factualSynopsis}` : factualSynopsis
  };
}

export function answerQueryDeterministic(query, analysis, breakdown = null) {
  const q = String(query || '').trim();
  const qLower = q.toLowerCase();
  const title = analysis?.script?.title || 'Untitled Screenplay';
  const m = analysis?.metrics || {};
  const t = analysis?.telemetry || {};
  const fmt = analysis?.formatting || {};
  const cont = analysis?.continuity || {};

  if (!m.totalWords) {
    return `"${title}" currently contains 0 authored words (${m.totalScenes || 0} active scenes). Open the Editor to write or import screenplay content before running deterministic queries.`;
  }

  // Scene-specific lookup (e.g. "Scene 3", "Sc. 12")
  const sceneMatch = qLower.match(/\b(?:scene|sc\.?)\s*#?\s*(\d+)\b/);
  if (sceneMatch) {
    const targetNum = parseInt(sceneMatch[1], 10);
    const sc = (m.sceneWordCounts || []).find(s => Number(s.sceneNumber) === targetNum);
    if (!sc) {
      return `Scene ${targetNum} was not found in "${title}" (active scenes: 1 to ${m.totalScenes}).`;
    }
    return `Measured Scene ${sc.sceneNumber} Telemetry ("${sc.slugline}"): ${sc.words} total words (${sc.dialogueWords} dialogue words across ${sc.dialogueBlocks} blocks, ${sc.actionWords} action words, D:A ratio ${sc.dialogueToActionRatio ?? 'N/A'}), est. ${sc.estPages} pages, ${sc.characterCount} speaking character(s): ${sc.charactersPresent?.join(', ') || 'None'}.`;
  }

  // Unsupported interpretive requests (subtext, emotion, theme) -> transparent boundary
  if (/\b(subtext|theme|thematic|moral|symbolism|metaphor|catharsis|empathy|emotional|psychological arc)\b/.test(qLower)) {
    const dStats = `dialogue density ${(t.dialogueDensity * 100).toFixed(1)}% (${m.totalDialogueWords} dialogue words, ${m.uniqueCharacters} characters)`;
    return `Boundary Notice: Interpretive AI analysis for "${q}" (theme, subtext, emotional resonance, or psychological arc) is NOT supported in Phase 5.2 deterministic mode.\n\nMeasured Facts Available for "${title}": ${m.totalScenes} scenes, ${m.totalWords} words, ${dStats}.`;
  }

  // Formatting / lint query
  if (/\b(?:format\w*|lint\w*|fountain|fdx|margin\w*|slugline\w*|syntax|rule\w*|capital\w*|error\w*)\b/.test(qLower)) {
    const topIssues = (fmt.findings || []).slice(0, 5).map(f => `[${f.severity}] ${f.rule_id} (line ${f.line_number ?? '?'}): ${f.message}`).join('\n- ');
    return `Deterministic P2 Formatting Report for "${title}" (${fmt.ruleSetVersion || 'ds_27 CC0-1.0'}):\n- Conformance Rate: ${((fmt.conformanceRate || 0) * 100).toFixed(1)}% (${fmt.elementCount || 0} elements parsed, ${fmt.errorCount || 0} error(s), ${fmt.warningCount || 0} warning(s), ${fmt.infoCount || 0} info)\n${topIssues ? `- Top Findings:\n- ${topIssues}` : '- Zero formatting violations detected.'}`;
  }

  // Pacing / tempo / length query
  if (/\b(?:pac(?:e|ed|ing)|tempo\w*|slow\w*|fast\w*|drag\w*|long\w*|short\w*|rhythm\w*|variance|ratio\w*|transition\w*|pages?)\b/.test(qLower)) {
    const dist = m.sceneLengthDistribution || {};
    const longRuns = t.consecutiveLongSceneDetection || [];
    const shortRuns = t.consecutiveShortSceneDetection || [];
    const longest = [...(m.sceneWordCounts || [])].sort((a, b) => b.words - a.words).slice(0, 3)
      .map(s => `Sc.${s.sceneNumber} (${s.words}w)`).join(', ');
    return `Measured Pacing Telemetry for "${title}":\n- Scenes: ${m.totalScenes} (${m.totalWords} words; mean ${dist.mean}w, median ${dist.median}w, range ${dist.min}–${dist.max}w, stdDev ${dist.stdDev}w)\n- Dialogue-to-Action Ratio: ${t.dialogueToActionRatio} (${(t.dialogueDensity * 100).toFixed(1)}% dialogue density)\n- Explicit Transitions: ${t.sceneTransitionFrequency?.explicitTransitions || 0} (${t.sceneTransitionFrequency?.transitionsPerScene || 0}/scene)\n- Longest Scenes: ${longest || 'N/A'}\n- Consecutive Long-Scene Runs (>=2): ${longRuns.length ? longRuns.map(r => `Sc.${r.startScene}-${r.endScene}`).join(', ') : 'None'} · Consecutive Short Runs: ${shortRuns.length ? shortRuns.map(r => `Sc.${r.startScene}-${r.endScene}`).join(', ') : 'None'}\nNote: These are quantitative measurements, not subjective pacing quality scores.`;
  }

  // Dialogue / character / voice / cast query
  if (/\b(?:dialog\w*|speak\w*|character\w*|cast\w*|protagonist\w*|monologue\w*|lines?|turns?|exchanges?)\b/.test(qLower)) {
    const topChars = (m.characterDialogueDistribution || []).slice(0, 5)
      .map(c => `${c.name}: ${c.dialogueWords}w (${c.sharePct}% share across ${c.sceneCount} scene${c.sceneCount === 1 ? '' : 's'})`)
      .join('\n- ');
    const avg = m.averageDialogueLength || {};
    return `Measured Dialogue & Character Telemetry for "${title}":\n- Unique Characters: ${m.uniqueCharacters} (${m.speakingCharacters} speaking)\n- Dialogue Volume: ${m.totalDialogueWords} words across ${avg.totalDialogueBlocks || 0} blocks (avg ${avg.wordsPerDialogueBlock || 0} words/block, ${avg.wordsPerExchange || 0} words/exchange)\n${topChars ? `- Top Speakers:\n- ${topChars}` : '- No speaking character cues detected.'}`;
  }

  // Continuity / time / location query
  if (/\b(?:continu\w*|location\w*|int|ext|day|night|time\w*|props?|jumps?|order)\b/.test(qLower)) {
    const ie = m.interiorExteriorDistribution || {};
    const dn = m.dayNightDistribution || {};
    const topCont = (cont.issues || []).slice(0, 5).map(i => `[${i.severity}] Sc.${i.sceneNumber} (${i.code}): ${i.message}`).join('\n- ');
    return `Deterministic Continuity & Setting Facts for "${title}":\n- Interior/Exterior Split: INT=${ie.INT || 0}, EXT=${ie.EXT || 0}, INT/EXT=${ie.INT_EXT || 0}, EST=${ie.EST || 0}, Other=${ie.OTHER || 0}\n- Time-of-Day Split: DAY=${dn.DAY || 0}, NIGHT=${dn.NIGHT || 0}, Dawn/Dusk=${dn.DAWN_DUSK_TWILIGHT || 0}, Continuous/Later=${dn.CONTINUOUS_OR_LATER || 0}, Unspecified=${dn.OTHER_OR_UNSPECIFIED || 0}\n${topCont ? `- Flagged Checks (${cont.issuesCount}):\n- ${topCont}` : '- Zero heading/time-of-day continuity warnings flagged.'}`;
  }

  // Production / breakdown / call sheet / schedule query
  if (/\b(?:product\w*|breakdown\w*|vehicle\w*|costume\w*|wardrobe|fx|animal\w*|shoot\w*|schedule\w*|call ?sheet\w*)\b/.test(qLower)) {
    const byCat = breakdown?.byCategory || {};
    const catSummary = Object.entries(byCat).map(([k, v]) => `${k}: ${v}`).join(', ');
    const locCount = m.sceneHeadingDistribution?.uniqueLocationsCount || 0;
    return `Deterministic Production Extraction Summary for "${title}":\n- Scenes: ${m.totalScenes}, Unique Locations: ${locCount}, Speaking Cast: ${m.speakingCharacters}\n- Extracted Elements: ${catSummary || `${m.uniqueCharacters} Cast / ${locCount} Locations`}\n- Note: Physical elements (props, vehicles, costumes, FX, animals) extracted via keyword/pattern rules require human review in Production Breakdown.`;
  }

  // General overview fallback (100% measured facts)
  const top3 = (m.characterDialogueDistribution || []).slice(0, 3).map(c => `${c.name} (${c.dialogueWords}w)`).join(', ');
  return `Deterministic Screenplay Overview for "${title}":\n- Scope: ${m.totalScenes} scene(s), ${m.totalWords} total words (~${analysis.script?.pages || 1} pages)\n- Composition: ${m.totalDialogueWords} dialogue words / ${m.totalActionWords} action words (D:A ${t.dialogueToActionRatio})\n- Cast & Settings: ${m.uniqueCharacters} character(s)${top3 ? ` [Top: ${top3}]` : ''}, ${m.sceneHeadingDistribution?.uniqueLocationsCount || 0} location(s)\n- P2 Formatting Conformance: ${((fmt.conformanceRate || 0) * 100).toFixed(1)}% (${fmt.warningCount || 0} warnings, ${fmt.errorCount || 0} errors)\nAsk about "pacing", "dialogue", "formatting", "continuity", "production", or "Scene N" for targeted telemetry.`;
}
