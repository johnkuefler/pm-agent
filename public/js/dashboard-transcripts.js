// Meeting transcripts
    async function loadTranscripts() {
      const list = document.getElementById('transcript-list');
      document.getElementById('transcript-detail').style.display = 'none';
      list.style.display = 'block';
      try {
        const r = await api('/transcripts');
        const transcripts = await r.json();
        if (transcripts.length === 0) {
          list.innerHTML = '<p class="empty">No transcripts yet. Transcripts are saved when meetings end.</p>';
          return;
        }
        list.innerHTML = transcripts.map(t => `
          <div class="task-item" style="cursor: pointer; display: flex; justify-content: space-between; align-items: center;">
            <div style="flex: 1;" onclick="viewTranscript('${escHtml(t.bot_id)}')">
              <div class="task-action">${escHtml(t.title || t.bot_id)}</div>
              <div class="task-meta">
                ${t.utterance_count} utterances · ${t.ended ? 'ended ' + new Date(t.ended).toLocaleString() : '<span style="color: var(--warn);">In progress</span>'}
                ${t.notes_status ? ' · Notes: ' + escHtml(t.notes_status) : ''}
              </div>
            </div>
            <button class="btn btn-danger btn-sm" onclick="event.stopPropagation(); deleteTranscript('${escHtml(t.bot_id)}')" style="margin-left: 12px; flex-shrink: 0;">Delete</button>
          </div>
        `).join('');
      } catch (e) { list.innerHTML = '<p class="empty">Failed to load transcripts.</p>'; }
    }
    let currentTranscriptBotId = null;

    async function viewTranscript(botId) {
      currentTranscriptBotId = botId;
      document.getElementById('transcript-list').style.display = 'none';
      const detail = document.getElementById('transcript-detail');
      const content = document.getElementById('transcript-content');
      detail.style.display = 'block';
      document.getElementById('transcript-detail-title').textContent = 'Transcript: ' + botId;
      document.getElementById('transcript-delete-btn').onclick = () => deleteTranscript(botId);
      content.innerHTML = 'Loading...';
      try {
        const r = await api('/transcripts/' + botId);
        if (!r.ok) { content.innerHTML = '<p class="empty">Transcript not found.</p>'; return; }
        const data = await r.json();
        document.getElementById('transcript-detail-title').textContent = data.meeting?.title || 'Transcript: ' + botId;
        renderUtterances(data.transcript, data.replyReviews, data.spokenOrder);
        content.insertAdjacentHTML('afterbegin', renderMeetingAssistance(data));
      } catch (e) { content.innerHTML = '<p class="empty">Failed to load transcript.</p>'; }
    }

    function renderUtterances(transcript, reviews = [], order = Array.from(transcript.keys())) {
      const labels = {
        zoomMissed:'Check whether the question was answered',
        zoomStoppedShort:'Could Nora have checked further?',
        zoomPromiseOnly:'Check whether Nora delivered the promised result later',
        zoomNoProgress:'Did the follow-up add detail?',
        zoomContradiction:'Compare with the speaker’s earlier facts',
        zoomEmbellishment:'Check for an unsupported detail',
        zoomContinuityLoss:'Compare this answer with the previous turn',
        zoomTone:'Check tone or unsolicited advice'
      };
      const flags = new Map(reviews.map(r => [r.index, r.flags.map(k => labels[k]).filter(Boolean)]));
      const delays = new Map(reviews.filter(r=>Number.isFinite(r.gapMs)).map(r=>[r.index,r.gapMs]));
      const content = document.getElementById('transcript-content');
      content.innerHTML = order.map(i => {
        const u = transcript[i];
        return `
        <div id="utt-${i}" style="padding: 4px 0; border-bottom: 1px solid var(--surface); display: flex; justify-content: space-between; align-items: flex-start; gap: 8px;">
          <div style="flex: 1;">
            <strong style="color: var(--accent-ink);">${escHtml(u.speaker)}</strong>
            <span style="color: var(--dim); font-size: 11px; margin-left: 8px;">${new Date(u.spoken_at || u.timestamp).toLocaleTimeString()}</span>
            ${delays.has(i) ? '<small style="color:var(--dim)"> · '+(delays.get(i)/1000).toFixed(2)+'s to reply</small>' : ''}
            <div style="color: var(--text-2);">${escHtml(u.text)}</div>
            ${flags.get(i)?.length ? '<div style="color: var(--warn); font-size: 12px;">Suggested review · '+escHtml(flags.get(i).join(' · '))+'</div>' : ''}
          </div>
          <div style="display: flex; gap: 4px; flex-shrink: 0; padding-top: 2px;">
            <button class="btn btn-success btn-sm" onclick="editUtterance(${i}, '${escHtml(u.speaker).replace(/'/g, "\\'")}', '${escHtml(u.text).replace(/'/g, "\\'")}')">Edit</button>
            <button class="btn btn-danger btn-sm" onclick="deleteUtterance(${i})">Del</button>
          </div>
        </div>
      `; }).join('');
    }

    function editUtterance(idx, speaker, text) {
      const el = document.getElementById('utt-' + idx);
      if (!el) return;
      el.innerHTML = `
        <div style="flex: 1;">
          <input id="edit-utt-speaker-${idx}" value="${escHtml(speaker)}" placeholder="Speaker" style="margin-bottom: 4px; font-size: 13px;" />
          <textarea id="edit-utt-text-${idx}" placeholder="Text" style="font-size: 13px; min-height: 40px;">${escHtml(text)}</textarea>
        </div>
        <div style="display: flex; gap: 4px; flex-shrink: 0; align-self: center;">
          <button class="btn btn-primary btn-sm" onclick="saveUtterance(${idx})">Save</button>
          <button class="btn btn-danger btn-sm" onclick="viewTranscript(currentTranscriptBotId)">Cancel</button>
        </div>`;
      document.getElementById('edit-utt-speaker-' + idx).focus();
    }

    async function saveUtterance(idx) {
      const speaker = document.getElementById('edit-utt-speaker-' + idx).value.trim();
      const text = document.getElementById('edit-utt-text-' + idx).value.trim();
      if (!speaker || !text) return;
      await api('/transcripts/' + currentTranscriptBotId + '/utterances/' + idx, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ speaker, text })
      });
      viewTranscript(currentTranscriptBotId);
    }

    async function deleteUtterance(idx) {
      if (!confirm('Delete this utterance?')) return;
      await api('/transcripts/' + currentTranscriptBotId + '/utterances/' + idx, { method: 'DELETE' });
      viewTranscript(currentTranscriptBotId);
    }

    function closeTranscript() {
      document.getElementById('transcript-detail').style.display = 'none';
      document.getElementById('transcript-list').style.display = 'block';
    }

    async function deleteTranscript(botId) {
      if (!confirm('Delete this transcript? This cannot be undone.')) return;
      try {
        const r = await api('/transcripts/' + botId, { method: 'DELETE' });
        if (r.ok) {
          loadTranscripts();
        } else {
          const data = await r.json();
          alert('Failed to delete: ' + (data.error || 'unknown error'));
        }
      } catch (e) { alert('Failed: ' + e.message); }
    }

    function renderMeetingAssistance(data) {
      const prep = data.preparation;
      const notes = data.notes;
      const result = notes?.result;
      let html = '';
      if (prep) html += `<details style="margin-bottom:16px"><summary>Meeting preparation: ${escHtml(prep.status)}</summary>
        <p style="white-space:pre-wrap">${escHtml(prep.brief || prep.error || 'Preparation is queued for shortly before the meeting.')}</p>
        ${(prep.gaps || []).map(g => `<p>${escHtml(g)}</p>`).join('')}</details>`;
      if (notes) html += `<section style="margin-bottom:24px"><h3>Meeting notes</h3>
        <p>${notes.status === 'ready' ? 'Draft for review. Proposed tasks have not been created in Teamwork.'
          : escHtml(notes.error || (notes.status === 'pending' ? (result
            ? 'Partial draft. Later corrections are still being reconciled. Refresh this meeting to check progress.'
            : 'Preparing notes. Refresh this meeting to check progress.') : 'Notes are prepared when the meeting ends.'))}</p>
        ${result ? `<p style="white-space:pre-wrap">${escHtml(result.summary)}</p>` : ''}
        ${notes.screen?.length ? `<details open><summary>Shared screen (${notes.screen.length})</summary>
          <p>Text and observations from the shared screen. Times are local. Check important details against the original.</p>
          <ol style="list-style:none;padding:0">${notes.screen.map(item=>`<li style="display:flex;gap:14px;margin-bottom:12px">
            <time style="white-space:nowrap;font-variant-numeric:tabular-nums;color:var(--text-2)">${escHtml(new Date(item.timestamp).toLocaleTimeString())}</time>
            <span style="white-space:pre-wrap;overflow-wrap:anywhere">${escHtml(item.text)}</span></li>`).join('')}</ol>
          ${notes.screen_limit?'<p>The screen timeline reached its limit. Later views are omitted.</p>':''}</details>` : ''}
        ${[['decisions', 'Decisions'], ['todos', 'Proposed todos'], ['open_questions', 'Open questions'], ['risks', 'Risks and blockers']].map(([field, label]) =>
          result?.[field]?.length ? `<h4>${label}</h4><ul>${result[field].map(item => `<li style="margin-bottom:12px">${escHtml(item.text)}
            ${field === 'todos' ? `<div>Owner: ${escHtml(item.owner || 'Unconfirmed')} · Due: ${escHtml(item.due_text || 'Unconfirmed')}</div>` : ''}
            <details><summary>Transcript evidence: ${escHtml(item.speaker)}</summary>
              <a href="#utt-${Number(item.source_index)}">${escHtml(item.quote)}</a></details></li>`).join('')}</ul>` : '').join('')}
        </section>`;
      return html;
    }
