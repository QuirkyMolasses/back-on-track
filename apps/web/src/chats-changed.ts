export const CHATS_CHANGED = 'back-on-track:assistant-chats-changed';
/** Tells the lists of chats that one was recorded or deleted here. */
export const chatsChanged = () =>
  window.dispatchEvent(new Event(CHATS_CHANGED));
