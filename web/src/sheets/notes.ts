import { createNote } from "../api";
import { el } from "../dom";

export interface NotesSheetDeps {
  titleEl: HTMLElement;
  bodyEl: HTMLElement;
  provider?: string;
  showToast: (msg: string) => void;
  closeSheet: () => void;
}

export function renderNotesSheet(deps: NotesSheetDeps): void {
  const provider = deps.provider
    ? deps.provider.charAt(0).toUpperCase() + deps.provider.slice(1)
    : "Notes";
  const isMac = /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);
  const shortcutLabel = isMac ? "⌘↵" : "Ctrl+↵";

  deps.titleEl.textContent = `Notes (${provider})`;
  deps.bodyEl.innerHTML = "";

  const textarea = el("textarea", "note-composer");
  textarea.placeholder = `Write a quick note to ${provider}`;

  const actionsRow = el("div", "note-actions");
  const saveBtn = el("button", "btn active", `Save to ${provider}`);
  saveBtn.type = "button";
  saveBtn.title = `Save note (${shortcutLabel})`;

  const shortcutHint = el("span", "note-shortcut-hint");
  shortcutHint.append(el("kbd", "note-kbd", shortcutLabel), document.createTextNode(" to save"));
  actionsRow.append(saveBtn, shortcutHint);

  let saving = false;
  const submit = async () => {
    const text = textarea.value.trim();
    if (!text || saving) return;
    saving = true;
    saveBtn.disabled = true;
    const ok = await createNote(text);
    saving = false;
    saveBtn.disabled = false;
    if (ok) {
      textarea.value = "";
      deps.showToast(`Saved note to ${provider}`);
      deps.closeSheet();
    } else {
      deps.showToast("Could not save note");
    }
  };

  saveBtn.addEventListener("click", () => void submit());
  textarea.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void submit();
    }
  });

  deps.bodyEl.append(textarea, actionsRow);
  window.setTimeout(() => textarea.focus(), 40);
}
