import { createNote, listNotes } from "../api";
import { el } from "../dom";

export interface NotesSheetDeps {
  titleEl: HTMLElement;
  bodyEl: HTMLElement;
  provider?: string;
  showToast: (msg: string) => void;
}

export async function renderNotesSheet(deps: NotesSheetDeps): Promise<void> {
  const provider = deps.provider
    ? deps.provider.charAt(0).toUpperCase() + deps.provider.slice(1)
    : "Notes";
  deps.titleEl.textContent = `Notes (${provider})`;
  deps.bodyEl.innerHTML = "";

  const textarea = el("textarea", "note-composer");
  textarea.placeholder = `Write a quick note to ${provider}`;

  const actionsRow = el("div", "field-row");
  const saveBtn = el("button", "btn active", `Save to ${provider}`);
  saveBtn.type = "button";
  actionsRow.append(saveBtn);

  const listWrap = el("div", "settings-block");

  const refreshNotes = async () => {
    listWrap.innerHTML = "";
    const notes = await listNotes();
    if (notes.length === 0) return;
    listWrap.append(el("div", "settings-label", "Recent notes"));
    for (const n of notes) {
      listWrap.append(el("div", "note-card", n.text));
    }
  };

  saveBtn.addEventListener("click", async () => {
    const text = textarea.value.trim();
    if (!text) return;
    saveBtn.disabled = true;
    const ok = await createNote(text);
    saveBtn.disabled = false;
    if (ok) {
      textarea.value = "";
      deps.showToast(`Saved note to ${provider}`);
      await refreshNotes();
    } else {
      deps.showToast("Could not save note");
    }
  });

  deps.bodyEl.append(textarea, actionsRow, listWrap);
  window.setTimeout(() => textarea.focus(), 40);
  await refreshNotes();
}
