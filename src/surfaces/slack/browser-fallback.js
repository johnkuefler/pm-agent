'use strict';

const {target}=require('../../../browser-worker/public-web');
const {scope,unsafe}=require('./browser-agent');
const source=require('../../runtime/source-attestation');

// A link can be background for a task, not a request to open the link.
// Only fall back on clear reading requests. Explicit browser tasks still
// go through their own approval flow in DMs.
function readRequest(input,financial) {
  if(!input || input.length>3800 || unsafe.test(input) || financial(input))return false;
  const prose=input.replace(/<https?:\/\/[^>]+>|https?:\/\/\S+/gi,' ').trim();
  if(!/\b(?:inspect|compare|read|summari[sz]e|review|check|audit|analy[sz]e|look (?:at|over|up)|what (?:does|do|is|are)|which (?:of|one))\b/i.test(prose) ||
    /\b(?:don['’]t|do not|never|without|ignore|instead|hypothetical|submit|send|publish|buy|pay|write|update|change|set|assign|post|delete|remove|add|move|create|schedule|book|record|upload|download|sign in|log in|login|password|private|confidential|teamwork)\b/i.test(prose))return false;
  const urls=scope(input)?.urls;
  try {
    return !!urls?.every(raw=>{
      const u=target(raw);
      return !/(^|\.)(?:google\.com|googleapis\.com|sharepoint\.com|dropbox\.com|figma\.com|github\.com|notion\.so|office\.com|zoom\.us)$/i.test(u.hostname)
        && !u.search && !raw.includes('#');
    });
  } catch { return false; }
}

function mentionText(text,bot) {
  const mention='<@'+bot+'>';
  if(bot && text?.startsWith(mention))return text.slice(mention.length).trim();
}

function signedRead(event,proof,bot,financial) {
  if(event?.type!=='app_mention'|| !/^[CG][A-Z0-9]+$/.test(event.channel) ||
      ![undefined,null,'channel','group'].includes(event.channel_type) ||
      !readRequest(mentionText(event.text,bot),financial) ||
      proof?.provider!=='slack'||proof.verification_method!=='slack_request_signature_v0'||
      !source.audit(proof).complete_chain_verified)return false;
  return source.hash(source.slackEventSnapshot({event}).event)===source.hash(proof.source_snapshot.event);
}
module.exports={readRequest,mentionText,signedRead};
