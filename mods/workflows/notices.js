// Track each occurrence so rerenders cannot restart its timer, and an older
// timer cannot hide a newer notice. Undo state lives separately in the editor.
export class AutoDismissNotices {
  constructor() { this.items = new Map(); }
  visible(key, version, cx) {
    let item = this.items.get(key);
    if (!item || item.version !== version) {
      item = { version, hidden: false };
      this.items.set(key, item);
      const current = item;
      cx.timer.after(5000, cx => {
        if (this.items.get(key) !== current || current.hidden) return;
        current.hidden = true; cx.notify();
      });
    }
    return !item.hidden;
  }
  dismiss(key) { const item = this.items.get(key); if (item) item.hidden = true; }
}
