'use strict';

// Exercise the same event-scoped handoff as production with a deterministic model response.
module.exports=async function appraised(event,route,detail='ordinary',extra={}) {
  const decision={route,detail,...extra};
  await require('../../src/surfaces/slack/turn').classify(event,null,{plan:async()=>decision},event.text);
  return event;
};
