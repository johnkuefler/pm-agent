'use strict';

const { zoomLink } = require('../../integrations/zoom-meetings');

async function calendarCollaboration(service, cfg, event) {
  const url = event.meeting_url || event.raw?.hangoutLink || event.raw?.onlineMeeting?.joinUrl;
  const room = zoomLink(url);
  if (!cfg?.calendarOrigin || !event.id) return false;
  if (event.cancelled) { await service.cancelCalendar(event.id); return true; }
  if (!room) return false;
  if (process.env.NORA_ZOOM_ENABLED !== '1') return true;
  const at = Date.parse(event.start_time || event.raw?.start?.dateTime);
  if (!Number.isFinite(at) || !event.id) return false;
  const origin = { ...cfg.calendarOrigin, team: cfg.workspace, direct: false, calendar: true, calendarEvent: event.id };
  const scheduledAt = new Date(at).toISOString();
  await service.cancelCalendar(event.id, { scheduledAt, roomId: room.id });
  const direct = cfg.conversationCalendarEvents?.includes(event.id);
  const key = await service.request({ requestId: 'calendar:' + event.id + ':' + scheduledAt + ':' + room.id, origin,
    topic: 'Calendar meeting', url: room.url, mode: direct ? 'conversation' : 'listen', scheduledAt });
  await service.advance(key);
  return true;
}
module.exports = { calendarCollaboration };
