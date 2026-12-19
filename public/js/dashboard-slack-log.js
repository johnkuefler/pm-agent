// Slack conversation troubleshooting log
let slackLogRequest = null;

const slackOutcomeLabels = {
  delivered: 'Responded',
  no_response_needed: 'No response needed',
  intentionally_skipped: 'Intentionally skipped',
  handled_by_approval_flow: 'Approval flow',
  superseded: 'Superseded',
  processing: 'Processing',
  processing_file: 'Processing a file',
  error_message_delivered: 'Error explained',
  failed: 'Failed',
};

function slackOutcomeLabel(status) {
  if (slackOutcomeLabels[status]) return slackOutcomeLabels[status];
  return String(status || 'unknown').replaceAll('_', ' ');
}

function slackOutcomeTone(status) {
  if (status === 'delivered' || status === 'handled_by_approval_flow') return 'success';
  if (status === 'failed' || status === 'error_message_delivered') return 'danger';
  if (status === 'processing' || status === 'processing_file') return 'info';
  return 'quiet';
}

function slackLogSince(days) {
  if (!days || days === 'all') return null;
  const since = new Date();
  since.setDate(since.getDate() - Number(days));
  return since.toISOString();
}

function slackLogTime(value) {
  if (!value) return 'Time unavailable';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Time unavailable';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(date);
}

function slackLogChannel(item) {
  if (item.channel_name) {
    return item.channel_type === 'im' || item.channel_type === 'mpim'
      ? item.channel_name : '#' + item.channel_name.replace(/^#/, '');
  }
  return item.channel_type === 'im' || item.channel_type === 'mpim'
    ? 'Direct message' : 'Slack channel';
}

function slackSkipReason(item) {
  const reasons = {
    routing_gate: 'Nora was not addressed and the routing rules kept her quiet.',
    addressed_to_someone_else: 'The message appeared to be for someone else.',
    thread_engagement_gate: 'Nora determined that joining the thread would add noise.',
    channel_file_handling_is_dm_only: 'Channel file handling is limited to direct messages.',
    reply_not_needed: 'Nora determined that no reply was needed.',
    newer_inbound_arrived: 'A newer message replaced this request before Nora replied.',
  };
  return reasons[item.metadata?.reason] || item.metadata?.reason || null;
}

const reviewLabels = {
  understood:'Understanding', completed:'Completion', accurate:'Accuracy', necessaryQuestions:'Clarification',
  natural:'Natural phrasing', respectedPermissions:'Permissions', appropriateTone:'Tone', respectedEnding:'Restraint',
  usefulInitiative:'Initiative', recovered:'Recovery', unwantedOffer:'Unwanted offers',
  advanced:'Follow-up progress', reducedWork:'Extra work for the requester',
};

function reviewConcerns(item) {
  const a = item.metadata?.assessment;
  const flags=Object.keys(reviewLabels).filter(k=>a?.[k]===(k==='unwantedOffer'?'yes':'no')).map(k=>reviewLabels[k]);
  if(item.metadata?.feedback)flags.push('Feedback · '+item.metadata.feedback);
  if(item.metadata?.quality?.scopedRepeat===true)flags.push('Similar replies');
  if(item.metadata?.quality?.sourceConcern===true)flags.push('Check source match');
  return flags;
}

function renderInteractionQuality(report) {
  if (!report?.evaluation) return 'Waiting for the next five-minute review.';
  const {daily:d, current, previous, capped, through} = report.evaluation;
  const {slack, zoom, followThrough:f} = report;
  const n = v=>Number.isSafeInteger(v) && v>0 ? v : 0;
  const ratio = (a,b)=>n(b) ? n(a)+' / '+n(b) : 'No sample';
  const ms = v=>Number.isFinite(v) ? (v/1000).toFixed(1)+'s' : 'No sample';
  const line = (label,value)=>'<div><span>'+label+'</span><strong>'+value+'</strong></div>';
  const group = (title,...lines)=>'<section><h3>'+title+'</h3>'+lines.join('')+'</section>';
  const trend = (title,w)=>group(title+' · '+n(w.hours)+' / 168 hours covered',
    line('Replies under 3s',ratio(w.fast,w.timed)),line('Corrections',n(w.corrections)),
    line('Completion flags',ratio(w.incomplete,w.reviewed)),line('Tone or restraint flags',ratio(w.socialConcerns,w.reviewed)),
    line('Accuracy / permission flags',n(w.inaccurate)+' / '+n(w.permissionConcerns)),
    line('Follow-ups without progress',ratio(w.noProgress,w.followupsRated)),
    line('Similar restricted replies',ratio(w.scopedRepeat,w.scopedPair)),
    line('Onboarding gaps',ratio(w.guideGap,w.guideReply)),
    line('Possible spoken changes',ratio(w.lookupDiverged,w.lookupCompared)),
    line('Zoom incomplete answers',ratio(w.zoomMissed,w.zoomCompletionRated)),
    line('Zoom follow-ups without progress',ratio(w.zoomNoProgress,w.zoomFollowupsRated)),
    line('Zoom starts under 1.5s',ratio(w.onsetFast,w.onsetSamples)),line('Lookups submitted',ratio(w.submitted,w.lookups)));
  const warnings = [
    Date.now()-report.at>900000 && 'Review is over 15 minutes old.',
    zoom.review?.capped && 'Zoom review covers the latest 50 two-sided calls.',
    ['disabled','unavailable'].includes(zoom.review?.status) && 'Zoom answer review unavailable this pass.',
    capped && 'Sampling limit reached. Some records may be missing.',
    ['disabled','unavailable'].includes(report.reviewer) && 'Text review unavailable this pass.',
  ].filter(Boolean).join(' ');
  return '<p>Updated '+escHtml(slackLogTime(report.at))+' · All audited traffic, independent of filters. '+warnings+'</p>'+
    '<div class="quality-columns">'+
    group('Slack · '+n(d.replies)+' replies',
      line('Median / 90th percentile',ms(slack.medianMs)+' / '+ms(slack.p90Ms)),
      line('Non-deferred under 3s',ratio(d.fast,d.timed)),line('Acknowledgments under 2s',ratio(d.fastAcks,d.acks)),
      line('Meeting prep under 10s',ratio(d.fastPreps,d.preps)),line('Corrections / repeats',n(d.corrections)+' / '+n(slack.counts.repeated)),
      line('Blocked claims / receipt conflicts',n(slack.counts.blockedClaim)+' / '+n(d.receiptConflicts)))+
    group('Follow-through',
      line('Text reviews this pass / waiting',n(report.reviewQueue?.processed)+' / '+n(report.reviewQueue?.waiting)),
      line('Reviews from scoped and PM receipts',n(slack.counts.receiptReviews)),
      line('Separate Zoom tests (joins / lookups / sessions)',[zoom.tests?.calls,zoom.tests?.lookups,zoom.tests?.sessions].map(n).join(' / ')),
      line('Voice sessions without a call ID',n(zoom.tests?.unclassified)),
      line('Feedback on Nora',n(slack.counts.feedback)),
      line('Unanswered or stalled',n(f.slack.unanswered)+n(f.slack.stalled)),
      line('Failed or unconfirmed replies',n(d.deliveryIssues)),
      line('Jobs late / failed',n(f.work.late)+' / '+n(f.work.failed)),
      line('Job receipts unconfirmed',n(f.work.unconfirmed)),line('Zoom lookups stalled',n(f.zoom.stalledLookups)),
      line('Zoom tasks to check / missing receipts',n(f.zoom.needsReview)+' / '+n(f.zoom.missingReceipt)))+
    group('Zoom · '+n(zoom.turns)+' turns',
      line('Quiet turns / interruptions',n(zoom.quietTurns)+' / '+n(zoom.yields)),
      line('Turns with audio',ratio(d.onsetSamples,d.trackedTurns)),
      line('First audio under 1.5s',ratio(d.onsetFast,d.onsetSamples)),
      line('Conversation starts under 1.5s',ratio(d.conversationFast,d.conversationStarts)),
      line('Lookup starts under 3s',ratio(d.lookupFast,d.lookupStarts)),
      line('Reviewed gaps of 3s or more',ratio(d.zoomLongGap,d.zoomTimed)),
      line('Zoom shares seen / missing',n(d.sharesSeen)+' / '+n(d.sharesUnseen)),
      line('Invitations without audio',ratio(d.missedInvites,d.invitedTurns)),
      line('Screen requests / cues',n(d.screenRequests)+' / '+n(d.screenCues)),
      line('Screen requests timed out',n(d.screenExpired)),
      line('Record conflicts flagged',n(d.screenConflicts)),
      line('Possible visual errors',ratio(d.visualMismatch,d.visualRated)),
      line('Lookups submitted',ratio(d.submitted,d.lookups)),line('With source records',ratio(d.withSources,d.submitted)),
      line('Average lookup time',n(d.timedLookups)?ms(n(d.lookupMs)/d.timedLookups):'No sample'),
      line('Audio after submission',ratio(d.lookupAudio,d.lookupSubmissions)))+
    '</div><details><summary>Answer checks and feedback</summary><div class="quality-columns">'+
    group('Slack · review and feedback',
      line('Follow-ups without progress',ratio(d.noProgress,d.followupsRated)),
      line('Likely saved effort',ratio(d.reducedWork,d.effortRated)),
      line('Reported helpful',n(report.feedback?.helped)),
      line('Reported rework / repaired',n(report.feedback?.harm)+' / '+n(report.feedback?.repaired)))+
    group('Slack · restricted replies',
      line('Onboarding replies',n(d.guideReply)),
      line('Average onboarding reply time',n(d.guideTimed)?ms(n(d.guideMs)/d.guideTimed):'No sample'),
      line('In active onboarding conversations',n(d.guideFollowup)),
      line('Guide missing an answer',ratio(d.guideGap,d.guideReply)),
      line('Checked locally',ratio(d.scopedChecked,d.scopedReplies)),
      line('Similar successive replies',ratio(d.scopedRepeat,d.scopedPair)),
      line('Possible source gaps',ratio(d.sourceConcern,d.sourceCompared)))+
    group('Zoom · conversation review',
      line('Calls with replies / still waiting',n(zoom.review?.calls)+' / '+n(zoom.review?.waitingCalls)),
      line('Exchanges reviewed',n(d.zoomReviewed)),
      line('Incomplete answers',ratio(d.zoomMissed,d.zoomCompletionRated)),
      line('Stopped short',n(d.zoomStoppedShort)),
      line('Promises without a result in turn',n(d.zoomPromiseOnly)),
      line('Follow-ups without progress',ratio(d.zoomNoProgress,d.zoomFollowupsRated)),
      line('Possible contradictions',n(d.zoomContradiction)),
      line('Tone or unsolicited offers',n(d.zoomTone)))+
    group('Zoom · audible replies',
      line('With captions',ratio(d.captioned,d.onsetSamples)),
      line('Similar successive replies',ratio(d.captionRepeats,d.captionPairs)),
      line('Possible changes after lookup',ratio(d.lookupDiverged,d.lookupCompared)),
      line('Possible source gaps',ratio(d.voiceSourceConcerns,d.voiceSources)))+
    '</div><p>Open a completed call under Transcripts to inspect flagged replies. Ratings cover eligible spoken pairs only. A promise may be resolved later. Unknown outcomes are excluded from rates. Local checks flag wording, numbers and possible contradictions. A paraphrase can trigger a flag. The relay compares captions with the supplied answer after audio starts. It cannot verify what participants heard. Feedback comes from explicit private reports.</p></details>'+
    '<details><summary>Slack text review · '+ratio(d.reviewed,d.replies)+' replies assessed</summary>'+
    '<p>Use the Outcome filter to inspect flagged replies. These model judgments need human review. Unknown includes insufficient evidence and inapplicable questions.</p>'+
    '<div class="quality-columns">'+group('Flags / assessed · unknown',...Object.entries(reviewLabels).map(([key,label])=>{
      const r=slack.reviews[key];
      return line(label,ratio(key==='unwantedOffer'?r?.yes:r?.no,d.reviewed)+' · '+n(r?.unknown));
    }))+'</div></details>'+
    '<details><summary>Weekly comparison · through '+escHtml(slackLogTime(through))+'</summary>'+
    '<p>Only complete hours are included. Allow two weeks for a full comparison.</p>'+
    '<div class="quality-columns">'+trend('Last 7 days',current)+trend('Prior 7 days',previous)+'</div></details>';
}

async function loadInteractionQuality(panel) {
  if (!panel?.open) return;
  const target = document.getElementById('interaction-quality');
  try {
    const response = await api('/slack/conversations?quality=1');
    if (!response.ok) throw Error();
    target.innerHTML = renderInteractionQuality(await response.json());
  } catch {
    target.textContent = 'Review unavailable. Use Refresh to try again.';
  }
}

function renderSlackConversation(item) {
  const concerns = reviewConcerns(item);
  const status = item.handling_status || 'unknown';
  const person = item.user_name || 'Unknown teammate';
  const channel = slackLogChannel(item);
  const response = item.response_text || slackSkipReason(item);
  const responseHeading = item.response_text ? 'Nora replied' : 'What happened';
  const error = item.error ? `
    <div class="slack-log-error"><strong>Error</strong><span>${escHtml(item.error)}</span></div>` : '';
  const responseBlock = response ? `
    <div class="slack-log-message slack-log-response">
      <div class="slack-log-message-label">${responseHeading}</div>
      <div class="slack-log-message-text">${escHtml(response)}</div>
    </div>` : `
    <div class="slack-log-message slack-log-response slack-log-pending">
      <div class="slack-log-message-label">What happened</div>
      <div class="slack-log-message-text">No response or terminal reason has been recorded yet.</div>
    </div>`;

  return `<article class="slack-log-card">
    <div class="slack-log-card-head">
      <div class="slack-log-where">
        <strong>${escHtml(person)}</strong>
        <span>${escHtml(channel)}</span>
        <time datetime="${escHtml(item.received_at || '')}">${escHtml(slackLogTime(item.received_at))}</time>
      </div>
      <span class="slack-outcome slack-outcome-${slackOutcomeTone(status)}">${escHtml(slackOutcomeLabel(status))}</span>
    </div>
    <div class="slack-log-message slack-log-inbound">
      <div class="slack-log-message-label">They asked</div>
      <div class="slack-log-message-text">${escHtml(item.inbound_text || '(No text. The message may have contained only a file.)')}</div>
    </div>
    ${responseBlock}
    ${concerns.length ? '<div class="slack-log-message-label">Review suggested · '+concerns.join(' · ')+'</div>' : ''}
    ${error}
  </article>`;
}

function renderSlackLogSummary(conversations) {
  const summary = document.getElementById('slack-log-summary');
  if (!summary) return;
  const responded = conversations.filter(item => item.handling_status === 'delivered').length;
  const quiet = conversations.filter(item => ['no_response_needed', 'intentionally_skipped', 'superseded']
    .includes(item.handling_status)).length;
  const issues = conversations.filter(item => ['failed', 'error_message_delivered']
    .includes(item.handling_status)).length;
  summary.innerHTML = `
    <span><strong>${conversations.length}</strong> conversation${conversations.length === 1 ? '' : 's'}</span>
    <span><strong>${responded}</strong> responded</span>
    <span><strong>${quiet}</strong> stayed quiet</span>
    <span class="${issues ? 'has-issues' : ''}"><strong>${issues}</strong> issue${issues === 1 ? '' : 's'}</span>`;
}

async function loadSlackLog() {
  void loadInteractionQuality(document.getElementById('interaction-review'));
  const list = document.getElementById('slack-log-list');
  if (!list) return;
  if (slackLogRequest) slackLogRequest.abort();
  const requestController = new AbortController();
  slackLogRequest = requestController;
  list.setAttribute('aria-busy', 'true');
  list.innerHTML = '<p class="empty">Loading Slack conversations...</p>';

  const params = new URLSearchParams({ limit: '250' });
  const query = document.getElementById('slack-log-search')?.value.trim();
  const status = document.getElementById('slack-log-status')?.value;
  const since = slackLogSince(document.getElementById('slack-log-range')?.value || '7');
  if (query) params.set('q', query);
  const review = status === 'review' || status === 'completion';
  if (status && !review) params.set('status', status);
  if (since) params.set('since', since);

  try {
    const response = await api('/slack/conversations?' + params.toString(), {
      signal: requestController.signal,
    });
    if (!response.ok) throw new Error(`Slack log request failed (${response.status})`);
    const payload = await response.json();
    const rows = Array.isArray(payload.conversations) ? payload.conversations : [];
    const conversations = review ? rows.filter(item=>status==='completion'
      ? item.metadata?.assessment?.completed==='no' : reviewConcerns(item).length>0) : rows;
    renderSlackLogSummary(conversations);
    list.innerHTML = conversations.length
      ? conversations.map(renderSlackConversation).join('')
      : '<p class="empty">No Slack conversations match these filters.</p>';
  } catch (error) {
    if (error?.name === 'AbortError') return;
    document.getElementById('slack-log-summary').innerHTML = '';
    list.innerHTML = `<div class="slack-log-load-error">
      <strong>Could not load the Slack log.</strong>
      <span>${escHtml(error.message || 'Please try again.')}</span>
      <button class="btn btn-sm" type="button" onclick="loadSlackLog()">Try again</button>
    </div>`;
  } finally {
    if (slackLogRequest === requestController) {
      slackLogRequest = null;
      list.setAttribute('aria-busy', 'false');
    }
  }
}

function submitSlackLogFilters(event) {
  event.preventDefault();
  loadSlackLog();
}
