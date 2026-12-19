# Emotional continuity in Nora's Zoom voice

December 7, 2026. Research and opt-in listening pilot.

## The behavior worth building

When a client withdraws approval, Nora should sound composed and help the team decide what to pause. If one reviewer signs, there is progress and an open risk. If the last reviewer signs, a brief release of tension makes sense. When someone asks what day the launch is, “tomorrow” is enough. An approval on a different account should have no bearing on the original risk.

The 0 to 10 control sets how much of Nora's reaction should be audible. A second decision concerns what happened and whether it changes an issue already under discussion. Keeping these decisions independent lets a team choose a quiet Nora who still follows the situation.

## What the evidence supports

| Evidence | Design implication and limits |
| --- | --- |
| Marsella and Gratch model how an agent reassesses an event as its interpretation of the situation changes. Their worked example illustrates fast reactions and slower reassessment. [EMA](https://www.stacymarsella.org/publications/pdf/EMA_Dynamics.pdf) | Keep the cause of concern available so a later fact can resolve it. The work supplies a mechanism. It does not establish an optimal temperament for a PM. |
| A 2025 EMNLP paper separates initial appraisal, secondary appraisal and reappraisal. A 2026 patient-simulation preprint decomposes trigger recognition and appraisal across agents and explicitly identifies inference delay as a deployment limitation. [EMNLP study](https://aclanthology.org/2025.findings-emnlp.1288/) and [CPM-MultiAgent](https://arxiv.org/abs/2607.07824) | Borrow the distinction between event and significance. The patient and third-person text evaluations do not measure live workplace speech. One bounded background classifier is enough to test whether this idea transfers. |
| HumDial-EIBench evaluated eight audio models on human-recorded conversations. Models struggled with changes across turns and tended to favor the words when tone contradicted them. Appropriate wording and appropriate vocal delivery sometimes diverged. [HumDial-EIBench](https://arxiv.org/abs/2604.11594) | Judge the words and the sound separately. Include a sincere “great” and a dry “great” over bad news. An ambiguous voice cue alone is poor evidence for telling a colleague how they feel. |
| Emotion2vec learns acoustic representations and reports gains on speech emotion recognition across datasets and languages. Its objective is recognition from speech. [ACL paper](https://aclanthology.org/2024.findings-acl.931/) | Speech embeddings could help compare delivery across Nora's **output** recordings. Identifying the launch whose approval was withdrawn requires event context. A vector similarity search adds little to that in-call decision. |
| InteractionBench compares systems on identical recorded input across timing, task accuracy and grounding. Full-Duplex-Bench also separates pause handling, interruption and backchanneling. [InteractionBench](https://arxiv.org/abs/2611.02430) and [Full-Duplex-Bench](https://github.com/DanielLin94144/Full-Duplex-Bench) | Reuse identical input across conditions. Listen for interruptions and whether a practical answer survives a change in tone. A classifier score alone cannot establish that the call got better. |

## The pilot

Nora's voice model listens continuously. The relay measures 1.08 seconds of quiet in the caller's audio before playing a reply. If the caller continues, the relay discards an obsolete opening and asks the model to yield. Network delays do not count as silence.

After a gap in the human transcript, GPT-6 Luna receives up to 700 characters of the current utterance and up to four recent issues from this voice session. It returns an event category and the index of the matching issue, if any. Code tracks each issue's open risk and selects from fixed delivery cues. The classifier cannot supply arbitrary voice instructions or take actions. Playback does not wait for classification.

The risk flag gives identical good news different significance depending on what came before. A confirmed resolution for the same risk can produce relief. A partial win can produce encouragement while keeping the risk open. A logistical question returns delivery to ordinary speech. The classifier uses words. The live voice model still hears pace, hesitation and emphasis directly.

The pilot is enabled with `NORA_MEETING_APPRAISAL=1` in an authorized conversation-mode meeting. Level zero bypasses classification. The meeting state stays in memory, expires after a minute of inactivity, and is cleared on mute and replacement. The request uses the existing OpenAI account with storage disabled. A relay can start eight new turns and recheck eight revised captions per minute, with 100 requests total. Each turn allows two background attempts and one final recheck shared by the provider and a stable solo caption after both earlier captions changed. Each request has a 3.5-second deadline. A timeout lets the normal voice conversation continue. The limits and expiry are engineering choices subject to listening tests. [Model documentation and pricing](https://developers.openai.com/api/docs/models/gpt-6-luna)

A provider acknowledgment says the control message reached the session timeline. It does not prove that the model followed it or used it before its first word. A cue about an unresolved risk can prepare the *next* exchange even if it arrives late for the current one. [GPT-Live session timing](https://developers.openai.com/api/docs/guides/live-conversations)

## Calibration and release decision

The initial live classifier matched both the expected event and issue relationship on eight of ten authored examples. It treated a hypothetical delay as real and overlooked partial progress. After clarifying those distinctions, it passed both retests plus nine of ten fresh examples. The remaining miss was “No, I meant the later flight, Nora,” which it classified as ambiguous. These small English-language sets guide tuning. They are not a population accuracy estimate.

The paired listening check uses a scripted withdrawal of launch approval, reinstatement for the same launch, and a routine date question. Both arms use the same three synthesized human-side recordings and the same real GPT-Live voice at 4/10. The harness saves returned PCM, transcript, classified events, sent cues, acknowledgments and approximate timing relative to the first audible output. It exercises the actual application relay outside Zoom. A negative response onset can be an early acknowledgment or an interruption. Listen to distinguish them.

Run `node scripts/compare-meeting-expression.js <output-directory> <turn1.wav> <turn2.wav> <turn3.wav>` with the voice provider credential. Use 24 kHz mono PCM16 inputs. These tests incur provider usage.

In the final paired run, GPT-Live acknowledged all three changes. The simulator returned concerned, relieved and steady in order. The interval from the first audible reply packet to **sending** its cue was 1.89, 4.12 and 2.79 seconds respectively. All three were late for the opening syllable. Both versions said “tomorrow” for the date. Both expressed relief after approval. The pilot started the setback response with a practical action while the baseline opened with a “gut punch” acknowledgment. The startup guidance also differed, and speech generation varies between runs. These observations establish that the state and delivery path work. They do not isolate an audible improvement attributable to the state. The open-risk cue prepares the model to recognize a possible recovery on the next turn while native audio handles the immediate response.

Before enabling the pilot for the team, compare randomized, unlabeled clips from routine logistics, actual setbacks, hypothetical setbacks, partial recoveries, corrections, unrelated wins, sarcasm and interruptions. Use both single-speaker and two-speaker audio and at least two renditions of the same words. Have listeners independently rate whether the reaction fit, whether the delivery sounded natural, and whether Nora answered the actual question. Separately record first audible response, overlaps, stale cues and recovery after interruption. Test 0, 4 and 8. A release needs a repeatable listener preference at the same slider level with routine answers, turn-taking and accuracy preserved. A real Zoom playback check covers the effect of the meeting transport.

## First-response delivery

The first production check received delivery cues 2.8 to 7.2 seconds into speech. The relay now includes conditional opening delivery for the native audio model in its initial session instructions. The model can act on meaning and tone while hearing the speaker, including unfamiliar phrasing and short utterances. A small local pass can also send a provisional hint on clear transcript fragments before Nora's reply is transcribed. It never waits for a completed turn or a model request. Hints are scoped to that utterance and yield to corrections. The asynchronous classifier supplies prior state and outstanding risk for future replies.

The deployed listening check runs inside the active container with `node scripts/compare-meeting-expression.js --deployed <output-directory> <wav-files...>`. It reads the active slider from the running app, uses the relay's deployed feature switch, verifies the provider echoed the opening instructions before streaming user audio, and records both send and acknowledgment times relative to audible reply onset. The isolated session uses synthetic meeting access and the actual voice provider. These timings measure transport and audible onset. Listener judgment determines how the opening sounds.
