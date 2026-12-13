// ===== Settings and meeting operations =====

    async function loadAdmin() {
      await Promise.all([loadConnections(), loadMcpConnections(), loadFinancialApproved(), loadEmotion(), modelSettings()]);
    }

    async function modelSettings(change) {
      const box = document.getElementById('model-choices');
      const save = document.getElementById('model-save'), undo = document.getElementById('model-undo');
      const status = document.getElementById('model-status');
      const labels={reasoning:'Complex work',conversation:'Everyday conversation',fast:'Quick answers and evaluations',
        slack:'Slack interpretation',voice:'Zoom interpretation',background:'News and video requests',
        screen:'Screen reading',planning:'Browser planning',guide:'Onboarding answers',guideScreen:'Onboarding screening'};
      save.disabled = undo.disabled = true;
      try {
        const res = await operatorApi('/admin/brain/models',change ? {method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(change)} : {});
        if(!res.ok)throw Error();
        const {version,assignments,choices,previous}=await res.json();
        box.replaceChildren();
        for(const [key,ids] of Object.entries(choices)){
          const label=document.createElement('label'), select=document.createElement('select');
          label.textContent=labels[key]||key;
          select.name=key;
          select.style.cssText='display:block;width:100%;margin-top:4px;padding:6px';
          for(const id of ids)select.add(new Option(id,id,false,id===assignments[key]));
          label.append(select);
          box.append(label);
        }
        save.onclick=()=>modelSettings({version,assignments:Object.fromEntries([...box.querySelectorAll('select')].map(s=>[s.name,s.value]))});
        undo.onclick=()=>modelSettings({version,undo:true});
        save.disabled=false;
        undo.disabled=!previous;
        status.textContent=change?'Saved. Other instances will refresh within 30 seconds.':'';
      } catch {status.textContent='Could not verify settings. Reopen Settings to reload.';}
    }

    async function emotionSetting(save) {
      const input = document.getElementById('emotion-level');
      const button = document.getElementById('emotion-save');
      const status = document.getElementById('emotion-status');
      input.disabled = button.disabled = true;
      status.textContent = '';
      try {
        const response = await operatorApi('/admin/brain/emotion', save ? {method:'PUT',
          headers:{'Content-Type':'application/json'}, body:JSON.stringify({level:Number(input.value)})} : {});
        if (!response.ok) throw new Error();
        const {level} = await response.json();
        input.value = level;
        document.getElementById('emotion-value').value = level;
        status.textContent = save ? 'Saved.' : '';
        input.disabled = button.disabled = false;
      } catch {
        status.textContent = save ? 'Could not save. Try again.' : 'Could not load. Reopen Settings to retry.';
        if (save) input.disabled = button.disabled = false;
      }
    }
    function loadEmotion() { return emotionSetting(false); }
    function saveEmotion() { return emotionSetting(true); }

    // ===== Live MCP connections =====
    let _editingMcpId = null;
    async function loadMcpConnections() {
      const list = document.getElementById('mcp-list');
      try {
        const r = await api('/admin/mcp');
        const conns = (await r.json()).connections || [];
        if (!conns.length) { list.innerHTML = '<p class="empty">No live connections yet. Add one below, authorize it if needed, then test it to discover tools.</p>'; return; }
        list.innerHTML = conns.map(c => `
          <div class="admin-list-item">
            <div style="flex:1;min-width:0;">
              <div class="admin-list-primary">${escHtml(c.name)} ${c.financial ? '<span style="color:var(--warn);font-size:12px;">financial</span>' : ''} ${c.enabled ? '' : '<span style="color:var(--muted);font-size:12px;">(disabled)</span>'}</div>
              <div class="admin-list-meta" style="word-break:break-all;">${escHtml(c.url_hint)} &middot; ${escHtml(c.auth_type.replaceAll('_', ' '))} &middot; ${c.access_mode === 'full' ? 'write enabled' : 'read only'}${c.deferred === true ? ' &middot; <span style="color:var(--accent-ink);">background: all tools</span>' : c.deferred === false ? ' &middot; <span style="color:var(--muted);">background: off</span>' : ''}</div>
              <div class="admin-list-meta">${escHtml(c.status)}${c.status_message ? `: ${escHtml(c.status_message)}` : ''}${c.last_tested ? ` &middot; tested ${new Date(c.last_tested).toLocaleString()}` : ''}</div>
              ${c.tools?.length ? `<div class="admin-list-meta">${c.tools.filter(t => t.allowed).length}/${c.tools.length} tools enabled</div>` : ''}
            </div>
            <div style="display:flex;gap:6px;flex-shrink:0;flex-wrap:wrap;justify-content:flex-end;">
              ${c.auth_type === 'oauth' && !c.oauth_connected ? `<button class="btn btn-primary btn-sm" onclick="connectMcpOAuth('${c.id}')">Connect</button>` : ''}
              <button class="btn btn-sm" onclick="testMcpConnection('${c.id}')">Test</button>
              <button class="btn btn-sm" style="background:var(--surface-2);color:var(--text-2);border:1px solid var(--border);" onclick="toggleMcp('${c.id}',${!c.enabled})">${c.enabled ? 'Disable' : 'Enable'}</button>
              <button class="btn btn-success btn-sm" onclick='editMcp(${JSON.stringify(c).replace(/'/g, "&#39;")})'>Edit</button>
              <button class="btn btn-danger btn-sm" onclick="deleteMcp('${c.id}','${escHtml(c.name).replace(/'/g, "\\'")}')">Delete</button>
            </div>
          </div>`).join('');
      } catch { list.innerHTML = '<p class="empty">Failed to load connections.</p>'; }
    }
    function updateMcpAuthFields() {
      const type = document.getElementById('mcp-auth-type').value;
      document.getElementById('mcp-bearer-fields').hidden = type !== 'bearer';
      document.getElementById('mcp-oauth-fields').hidden = !['oauth', 'client_credentials'].includes(type);
      document.getElementById('mcp-header-fields').hidden = type !== 'custom_headers';
      document.getElementById('mcp-url-token-note').hidden = type !== 'url_token';
    }
    async function saveMcpConnection() {
      const value = id => document.getElementById(id).value;
      const name = value('mcp-name').trim(), url = value('mcp-url').trim(), auth_type = value('mcp-auth-type');
      const t = document.getElementById('mcp-toast');
      if (!name || (!_editingMcpId && !url)) { t.className = 'toast err'; t.textContent = 'Name and URL are required'; return; }
      const deferSel = (document.getElementById('mcp-deferred') || {}).value || 'auto';
      const body = { name, auth_type, financial: document.getElementById('mcp-financial').checked,
        enabled: document.getElementById('mcp-enabled').checked, access_mode: document.getElementById('mcp-full-access').checked ? 'full' : 'read_only',
        deferred: deferSel === 'always' ? true : deferSel === 'never' ? false : null };
      if (url) body.url = url;
      if (value('mcp-token')) body.token = value('mcp-token');
      if (value('mcp-client-id').trim()) body.client_id = value('mcp-client-id').trim();
      if (value('mcp-client-secret')) body.client_secret = value('mcp-client-secret');
      if (value('mcp-scopes').trim()) body.scopes = value('mcp-scopes').trim();
      if (auth_type === 'custom_headers') {
        try { if (value('mcp-headers').trim()) body.headers = JSON.parse(value('mcp-headers')); }
        catch { t.className = 'toast err'; t.textContent = 'Custom headers must be valid JSON'; return; }
      }
      try {
        const r = await operatorApi(_editingMcpId ? `/admin/mcp/${_editingMcpId}` : '/admin/mcp', { method: _editingMcpId ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const d = await r.json(); if (!r.ok) { t.className = 'toast err'; t.textContent = d.error || 'Save failed'; return; }
        const savedId = d.connection.id; resetMcpForm(); await loadMcpConnections();
        t.className = 'toast ok'; t.textContent = d.connection.auth_type === 'oauth' ? 'Saved. Click Connect to authorize.' : 'Saved. Testing connection...';
        if (d.connection.auth_type !== 'oauth') await testMcpConnection(savedId);
      } catch (e) { t.className = 'toast err'; t.textContent = `Failed: ${e.message}`; }
    }
    function editMcp(c) {
      _editingMcpId = c.id;
      document.getElementById('mcp-name').value = c.name;
      ['mcp-url','mcp-token','mcp-client-id','mcp-client-secret','mcp-scopes','mcp-headers'].forEach(id => document.getElementById(id).value = '');
      document.getElementById('mcp-auth-type').value = c.auth_type || 'none';
      document.getElementById('mcp-financial').checked = !!c.financial;
      document.getElementById('mcp-enabled').checked = c.enabled !== false;
      document.getElementById('mcp-full-access').checked = c.access_mode === 'full';
      document.getElementById('mcp-deferred').value = c.deferred === true ? 'always' : c.deferred === false ? 'never' : 'auto';
      document.getElementById('mcp-form-title').textContent = 'Edit connection (blank secrets and URL keep their current values)';
      document.getElementById('mcp-save-btn').textContent = 'Save'; updateMcpAuthFields();
      document.getElementById('mcp-name').scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    function resetMcpForm() {
      _editingMcpId = null;
      ['mcp-name','mcp-url','mcp-token','mcp-client-id','mcp-client-secret','mcp-scopes','mcp-headers'].forEach(id => document.getElementById(id).value = '');
      document.getElementById('mcp-auth-type').value = 'none'; document.getElementById('mcp-financial').checked = false;
      document.getElementById('mcp-enabled').checked = true; document.getElementById('mcp-full-access').checked = false;
      document.getElementById('mcp-deferred').value = 'auto';
      document.getElementById('mcp-form-title').textContent = 'Add a connection'; document.getElementById('mcp-save-btn').textContent = 'Add'; updateMcpAuthFields();
    }
    async function connectMcpOAuth(id) {
      const t = document.getElementById('mcp-toast'); t.className = 'toast'; t.textContent = 'Starting secure authorization...';
      const r = await operatorApi(`/admin/mcp/${encodeURIComponent(id)}/oauth/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const d = await r.json(); if (!r.ok) { t.className = 'toast err'; t.textContent = d.error || 'Could not start OAuth'; return; }
      window.location.assign(d.authorize_url);
    }
    async function testMcpConnection(id) {
      const t = document.getElementById('mcp-toast'); t.className = 'toast'; t.textContent = 'Testing connection and discovering tools...';
      const r = await operatorApi(`/admin/mcp/${encodeURIComponent(id)}/test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const d = await r.json(); t.className = r.ok ? 'toast ok' : 'toast err'; t.textContent = r.ok ? d.connection.status_message : (d.error || 'Connection test failed');
      await loadMcpConnections();
    }
    async function toggleMcp(id, enabled) { await operatorApi(`/admin/mcp/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }) }); loadMcpConnections(); }
    async function deleteMcp(id, name) { if (!confirm(`Delete MCP connection "${name}"?`)) return; await operatorApi(`/admin/mcp/${id}`, { method: 'DELETE' }); loadMcpConnections(); }

    // Active bots - list + remove
    function fmtBotStatus(s) {
      const map = {
        ready: 'Ready',
        joining_call: 'Joining',
        in_call_recording: 'In call (recording)',
        in_call_not_recording: 'In call'
      };
      return map[s] || s || 'unknown';
    }
    function fmtBotMeetingUrl(u) {
      if (!u) return '';
      // The server normalizes meeting_url to a string, but be defensive: if some
      // future code path passes an object through, render it readably instead of
      // letting JS stringify it as "[object Object]".
      if (typeof u !== 'string') {
        try { return JSON.stringify(u); } catch { return ''; }
      }
      try {
        const url = new URL(u);
        return url.hostname + url.pathname;
      } catch { return u; }
    }
    async function loadActiveBots() {
      const list = document.getElementById('active-bots-list');
      try {
        const r = await api('/admin/active-bots');
        const d = await r.json();
        if (!Array.isArray(d.bots) || d.bots.length === 0) {
          list.innerHTML = '<p class="empty">No active bots.</p>';
          return;
        }
        list.innerHTML = d.bots.map(b => `
          <div class="admin-list-item">
            <div style="flex: 1; min-width: 0;">
              <div class="admin-list-primary" style="word-break: break-all;">${escHtml(fmtBotMeetingUrl(b.meeting_url) || '(no meeting URL)')}</div>
              <div class="admin-list-meta">${escHtml(fmtBotStatus(b.status))}${b.join_at ? ' · joins ' + escHtml(new Date(b.join_at).toLocaleString()) : ''} · ${escHtml(b.id)}</div>
            </div>
            <div style="display: flex; gap: 6px; flex-shrink: 0;">
              <button class="btn btn-danger" onclick="removeBot('${escHtml(b.id)}', '${escHtml(fmtBotMeetingUrl(b.meeting_url))}')">Remove</button>
            </div>
          </div>
        `).join('');
      } catch (e) {
        list.innerHTML = '<p class="empty">Failed to load active bots.</p>';
      }
    }
    async function removeBot(botId, label) {
      if (!confirm(`Remove Nora from "${label || botId}"?`)) return;
      const s = document.getElementById('active-bots-toast');
      try {
        const r = await api('/admin/bots/' + botId + '/leave', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        if (!r.ok) {
          const d = await r.json().catch(() => ({}));
          s.className = 'toast err'; s.textContent = 'Remove failed: ' + (d.error ? JSON.stringify(d.error) : r.status);
          return;
        }
        s.className = 'toast ok'; s.textContent = 'Removed.';
        loadActiveBots();
        setTimeout(() => s.style.display = 'none', 2500);
      } catch (e) { s.className = 'toast err'; s.textContent = 'Failed: ' + e.message; }
    }

    // Scheduled bots - list with duplicate detection + remove
    async function loadScheduledBots() {
      const list = document.getElementById('scheduled-bots-list');
      const dedupeBtn = document.getElementById('scheduled-dedupe-btn');
      try {
        const r = await api('/admin/scheduled-bots');
        const d = await r.json();
        if (!Array.isArray(d.bots) || d.bots.length === 0) {
          list.innerHTML = '<p class="empty">No scheduled bots.</p>';
          if (dedupeBtn) dedupeBtn.style.display = 'none';
          return;
        }
        // Show the bulk-dedupe button only when there are duplicates to clear.
        if (dedupeBtn) dedupeBtn.style.display = d.duplicate_count > 0 ? '' : 'none';
        const dupNote = d.duplicate_count > 0
          ? `<div style="background:var(--danger-soft);color:var(--danger);padding:8px 10px;border-radius:6px;margin-bottom:10px;font-size:12px;">${d.duplicate_count} duplicate bot${d.duplicate_count === 1 ? '' : 's'} detected - two or more bots queued for the same meeting within an hour. Remove individually below, or use Remove all duplicates above.</div>`
          : '';
        list.innerHTML = dupNote + d.bots.map(b => {
          const dupBadge = b.is_duplicate
            ? ' <span style="background:var(--danger-soft);color:var(--danger);padding:2px 6px;border-radius:4px;font-size:10px;font-weight:600;letter-spacing:0.5px;">DUPLICATE</span>'
            : '';
          const joinAt = b.join_at ? new Date(b.join_at).toLocaleString() : 'unknown';
          return `
          <div class="admin-list-item">
              <div style="flex: 1; min-width: 0;">
                <div class="admin-list-primary" style="word-break: break-all;">${escHtml(fmtBotMeetingUrl(b.meeting_url) || '(no meeting URL)')}${dupBadge}</div>
                <div class="admin-list-meta">joins ${escHtml(joinAt)} · ${escHtml(fmtBotStatus(b.status))} · ${escHtml(b.id)}</div>
              </div>
              <div style="display: flex; gap: 6px; flex-shrink: 0;">
                <button class="btn btn-danger" onclick="removeScheduledBot('${escHtml(b.id)}', '${escHtml(fmtBotMeetingUrl(b.meeting_url))}')">Remove</button>
              </div>
            </div>`;
        }).join('');
      } catch (e) {
        list.innerHTML = '<p class="empty">Failed to load scheduled bots.</p>';
      }
    }
    async function removeScheduledBot(botId, label) {
      if (!confirm(`Cancel the scheduled bot for "${label || botId}"?`)) return;
      const s = document.getElementById('scheduled-bots-toast');
      try {
        const r = await api('/admin/bots/' + botId + '/leave', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        if (!r.ok) {
          const d = await r.json().catch(() => ({}));
          s.className = 'toast err'; s.textContent = 'Remove failed: ' + (d.error ? JSON.stringify(d.error) : r.status);
          return;
        }
        s.className = 'toast ok'; s.textContent = 'Removed.';
        loadScheduledBots();
        setTimeout(() => s.style.display = 'none', 2500);
      } catch (e) { s.className = 'toast err'; s.textContent = 'Failed: ' + e.message; }
    }
    async function dedupeScheduledBots() {
      if (!confirm('Remove all duplicate scheduled bots? One bot is kept per meeting (the earliest-joining one); the rest are cancelled.')) return;
      const s = document.getElementById('scheduled-bots-toast');
      s.className = 'toast ok'; s.textContent = 'Removing duplicates…';
      try {
        const r = await api('/admin/scheduled-bots/dedupe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        const d = await r.json();
        if (!r.ok || d.error) {
          s.className = 'toast err'; s.textContent = 'Dedupe failed: ' + (d.error ? JSON.stringify(d.error) : r.status);
          return;
        }
        const failedCount = Array.isArray(d.failed) ? d.failed.length : 0;
        const failedNote = failedCount > 0 ? ` (${failedCount} failed - see logs)` : '';
        s.className = failedCount > 0 ? 'toast err' : 'toast ok';
        s.textContent = `Removed ${d.removed} duplicate bot${d.removed === 1 ? '' : 's'}${failedNote}.`;
        loadScheduledBots();
        setTimeout(() => s.style.display = 'none', 4000);
      } catch (e) { s.className = 'toast err'; s.textContent = 'Failed: ' + e.message; }
    }

    // Calendar auto-join
    async function loadCalendarStatus() {
      const el = document.getElementById('calendar-status');
      try {
        const r = await api('/calendar/status');
        const d = await r.json();
        if (!d.connected) {
          el.innerHTML = `
            <p class="empty" style="margin-bottom: 10px;">No calendar connected.</p>
            <button class="btn btn-primary btn-sm" onclick="connectCalendar()">Connect Nora's Google Calendar</button>`;
          return;
        }
        const connectedAt = d.connected_at ? new Date(d.connected_at).toLocaleString() : 'unknown';
        const lastSync = d.last_sync ? new Date(d.last_sync).toLocaleString() : 'never';
        const schedulingStatus = d.scheduling_enabled
          ? 'Real-time scheduling enabled'
          : 'Reconnect required to enable real-time scheduling';
        const reconnectButton = d.scheduling_enabled ? ''
          : '<button class="btn btn-primary" onclick="connectCalendar()">Reconnect</button>';
        el.innerHTML = `
          <div class="admin-list-item">
            <div style="flex: 1;">
              <div class="admin-list-primary">${escHtml(d.google_email)}</div>
              <div class="admin-list-meta">${escHtml(schedulingStatus)} · Connected ${escHtml(connectedAt)} · Last sync ${escHtml(lastSync)}</div>
            </div>
            <div style="display: flex; gap: 6px; flex-shrink: 0;">
              ${reconnectButton}
              <button class="btn btn-danger" onclick="disconnectCalendar()">Disconnect</button>
            </div>
          </div>`;
      } catch (e) {
        el.innerHTML = '<p class="empty">Failed to load calendar status.</p>';
      }
    }

    async function connectCalendar() {
      const s = document.getElementById('calendar-status-toast');
      try {
        const r = await api('/calendar/connect');
        const d = await r.json();
        if (d.authorize_url) {
          // Top-level redirect to Google's consent screen. After consent, Google bounces
          // back to /calendar/oauth/callback which then redirects to '/?calendar_connected=1'.
          window.location.href = d.authorize_url;
        } else {
          s.className = 'toast err'; s.textContent = d.error || 'Failed to start OAuth';
        }
      } catch (e) { s.className = 'toast err'; s.textContent = 'Failed: ' + e.message; }
    }

    async function disconnectCalendar() {
      if (!confirm("Disconnect Nora's calendar? She'll stop auto-joining meetings until you reconnect.")) return;
      const s = document.getElementById('calendar-status-toast');
      try {
        await api('/calendar', { method: 'DELETE' });
        s.className = 'toast ok'; s.textContent = 'Calendar disconnected';
        loadCalendarStatus();
      } catch (e) { s.className = 'toast err'; s.textContent = 'Failed: ' + e.message; }
    }

    // After the OAuth callback bounces back to '/?calendar_connected=1', show a toast
    // and refresh the admin view (if visible).
    (function handleCalendarConnectedRedirect() {
      const params = new URLSearchParams(window.location.search);
      if (params.get('calendar_connected') === '1') {
        // Clean the URL so a refresh doesn't re-toast.
        history.replaceState({}, '', window.location.pathname);
        setTimeout(() => {
          const s = document.getElementById('calendar-status-toast');
          if (s) { s.className = 'toast ok'; s.textContent = 'Calendar connected - Nora will start auto-joining invited meetings.'; }
          showTab('meeting');
        }, 200);
      }
    })();

    // Financial-approved Slack users
    async function loadFinancialApproved() {
      const list = document.getElementById('financial-approved-list');
      try {
        const r = await api('/slack/financial-approved');
        const d = await r.json();
        if (!d.approved || d.approved.length === 0) {
          list.innerHTML = '<p class="empty">No users on the approved list yet - every Slack user is currently treated as unapproved (fail-closed).</p>';
          return;
        }
        list.innerHTML = d.approved.map(u => `
          <div class="admin-list-item">
            <div style="flex: 1;">
              <div class="admin-list-primary">${escHtml(u.name || '(no name recorded)')}</div>
              <div class="admin-list-meta">${escHtml(u.user_id)}</div>
            </div>
            <div style="display: flex; gap: 6px; flex-shrink: 0;">
              <button class="btn btn-danger" onclick="removeApprovedUser('${escHtml(u.user_id)}', '${escHtml(u.name || u.user_id)}')">Remove</button>
            </div>
          </div>
        `).join('');
      } catch (e) {
        list.innerHTML = '<p class="empty">Failed to load approved list.</p>';
      }
    }

    async function addApprovedUser() {
      const s = document.getElementById('approved-status');
      const userId = document.getElementById('new-approved-userid').value.trim();
      const name = document.getElementById('new-approved-name').value.trim();
      if (!userId) { s.className = 'toast err'; s.textContent = 'Slack user ID required (starts with U)'; return; }
      if (!/^U[A-Z0-9]+$/.test(userId)) { s.className = 'toast err'; s.textContent = 'User IDs start with U and are alphanumeric (e.g. U07ABC123)'; return; }
      try {
        const r = await api('/slack/financial-approved/' + encodeURIComponent(userId), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(name ? { name } : {})
        });
        const d = await r.json();
        if (d.ok) {
          s.className = 'toast ok'; s.textContent = `Added ${name || userId}`;
          document.getElementById('new-approved-userid').value = '';
          document.getElementById('new-approved-name').value = '';
          loadFinancialApproved();
          setTimeout(() => s.className = 'toast', 2500);
        } else {
          s.className = 'toast err'; s.textContent = d.error || 'Failed to add';
        }
      } catch (e) { s.className = 'toast err'; s.textContent = 'Failed: ' + e.message; }
    }

    async function removeApprovedUser(userId, displayName) {
      if (!confirm(`Remove ${displayName} from the financial-approved list? They'll start getting redirected on financial questions.`)) return;
      try {
        await api('/slack/financial-approved/' + encodeURIComponent(userId), { method: 'DELETE' });
        loadFinancialApproved();
      } catch (e) { alert('Failed: ' + e.message); }
    }
