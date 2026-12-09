'use strict';

// All review commands and personal state stay in authenticated private Slack.
// A Zoom name, channel participant or model-generated claim cannot review a receipt.
function privateAnswerFeedback({ layer, access, workspace, scope, botId, post, answer, briefs, directory, serialize, financial }) {
  const audience = async origin => {
    if (origin.team !== workspace()) return [];
    const members = await access.slackAudience(origin, botId());
    return members.length === 1 && members[0] === origin.user ? members : [];
  };
  async function recheck(origin, item) {
    if (process.env.NORA_KNOWLEDGE_ENABLED !== '1') return false;
    const live = () => scope(origin);
    const revision = live()?.revision;
    const signal = AbortSignal.timeout(30000);
    let result;
    if (item.kind === 'knowledge') {
      if (!revision || revision !== item.revision) return false;
      result = await answer({ question: item.question, scopeNow: live, signal, extraChecks: 3 });
    } else {
      if (!briefs.enabled()) return false;
      await directory.warm();
      const client = directory.clients().find(c => c.id === item.kind);
      if (!client) return false;
      result = await briefs.respond(item.question, client, async () => {
        const users = await audience(origin);
        return { staff: users.length === 1, users, channel: false, scope: live() };
      }, signal);
    }
    if (!result?.sources?.length || live()?.revision !== revision || !(await audience(origin)).length
      || financial(result.text) || process.env.NORA_KNOWLEDGE_ENABLED !== '1') return false;
    const links = result.sources.map(s => '<' + s.url + '|' + s.title.replace(/[<>|&]/g,' ') + '>');
    const text = result.text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
    return Boolean((await post(origin, [text, links.join(' · ')].join('\n')))?.ok);
  }
  return (body, attestation) => layer.reviews.handle(body, attestation, {
    allowed: async origin => (await audience(origin)).length === 1, post, recheck, serialize,
  });
}
module.exports = { privateAnswerFeedback };
