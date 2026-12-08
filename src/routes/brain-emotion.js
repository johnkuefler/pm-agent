'use strict';

const { validLevel } = require('../runtime/brain/emotion');

function registerEmotionRoutes(app, {control, requireAuth, requireOperatorAuth}) {
  app.get('/admin/brain/emotion', requireAuth, async (_req, res) => {
    res.set('Cache-Control','no-store');
    try { res.json({level:(await control.refresh()).level}); }
    catch { res.status(503).json({error:'Could not load the emotion setting.'}); }
  });
  app.put('/admin/brain/emotion', requireAuth, requireOperatorAuth, async (req, res) => {
    const level = req.body?.level;
    if (!validLevel(level)) return res.status(400).json({error:'Choose a whole number from 0 to 10.'});
    try { res.json({level:(await control.save(level)).level}); }
    catch { res.status(503).json({error:'Could not save the emotion setting.'}); }
  });
}

module.exports = {registerEmotionRoutes};
