'use strict';

// Reviewed reactions only. The model chooses a key, never a URL or a live GIF search query.
// Channel conversation therefore never goes to a GIF search provider.
const GIFS = Object.freeze([
  Object.freeze({ id: 'typing', url: 'https://media.giphy.com/media/XIqCQx02E1U9W/giphy.gif',
    alt: 'Kermit frantically typing on a typewriter.',
    use: 'Self-directed joke about your own frantic AI thinking; never imply you are actually doing a task.' }),
  Object.freeze({ id: 'cheers', url: 'https://media.giphy.com/media/g9582DNuQppxC/giphy.gif',
    alt: 'Jay Gatsby smiles and raises a glass in a toast.',
    use: 'A playful toast in a casual celebratory exchange, not a routine work status update.' }),
  Object.freeze({ id: 'thumbs_up', url: 'https://media.giphy.com/media/111ebonMs90YLu/giphy.gif',
    alt: 'A boy at a computer turns and gives a thumbs-up.',
    use: 'Playful agreement or an amusingly understated thumbs-up when included in banter.' }),
  Object.freeze({ id: 'blink', url: 'https://media.giphy.com/media/l3q2K5jinAlChoCLS/giphy.gif',
    alt: 'A man blinks in amused disbelief.',
    use: 'Your own comical bewilderment at an absurd joke; never mock a teammate or a serious concern.' }),
]);

const DAY_MS = 24 * 60 * 60 * 1000;

function getBanterGif(id) {
  return GIFS.find(gif => gif.id === id) || null;
}

function availableBanterGifs(state = {}, now = Date.now()) {
  // A rolling limit cannot reset at midnight or on deployment. No back-to-back GIF replies.
  if (state.last_gif_at && (now - state.last_gif_at < DAY_MS
    || (state.text_replies_since_gif || 0) < 3)) return [];
  return GIFS.filter(gif => gif.id !== state.last_gif_id);
}

module.exports = { getBanterGif, availableBanterGifs };
