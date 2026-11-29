const STORAGE_KEY = "storytogether_v1";
const THEME_KEY = "storytogether_theme";
const SAVE_DELAY_MS = 400;
const HISTORY_LIMIT = 20;
const WORDS_PER_MINUTE = 200;

const AUTHOR_COLORS = { you: "#3b82f6", friend: "#10b981" };
const AUTHOR_LABELS = { you: "You", friend: "Friend" };

let state = loadState();
let currentAuthor = "you";
let currentStoryId = null;
let currentChapterId = null;
let saveTimer = null;
let modalResolver = null;

/* ---------- Storage ---------- */
function readStorage(key) {
  try {
    return localStorage.getItem(key);
  } catch (err) {
    console.warn("Could not read storage", err);
    return null;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch (err) {
    console.warn("Could not write storage", err);
  }
}

function normalizeState(raw) {
  if (!raw || !Array.isArray(raw.stories)) return { stories: [] };
  const now = Date.now();
  raw.stories.forEach((story) => {
    story.chapters = Array.isArray(story.chapters) ? story.chapters : [];
    story.createdAt = story.createdAt || now;
    story.updatedAt = story.updatedAt || now;
    story.chapters.forEach((ch) => {
      ch.paragraphs = Array.isArray(ch.paragraphs) ? ch.paragraphs : [];
      ch.history = Array.isArray(ch.history) ? ch.history : [];
    });
  });
  return raw;
}

function loadState() {
  const raw = readStorage(STORAGE_KEY);
  if (raw) {
    try {
      return normalizeState(JSON.parse(raw));
    } catch (err) {
      console.warn("Could not parse saved state", err);
    }
  }
  return { stories: [] };
}

function saveState() {
  writeStorage(STORAGE_KEY, JSON.stringify(state));
  setSaveStatus("Saved", "saved");
}

function scheduleSave() {
  setSaveStatus("Saving...", "saving");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveState, SAVE_DELAY_MS);
}

function setSaveStatus(text, cls) {
  const status = document.getElementById("save-status");
  if (!status) return;
  status.textContent = text;
  status.classList.remove("saving", "saved");
  if (cls) status.classList.add(cls);
}

/* ---------- Utilities ---------- */
function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
  });
}

function countWords(text) {
  return (String(text).match(/\S+/g) || []).length;
}

function slugify(text) {
  return String(text)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "story";
}

function relativeTime(ts) {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 604800) return `${Math.floor(s / 86400)}d ago`;
  return new Date(ts).toLocaleDateString();
}

function getCurrentStory() {
  return state.stories.find((s) => s.id === currentStoryId) || null;
}

function getCurrentChapter() {
  const story = getCurrentStory();
  if (!story) return null;
  return story.chapters.find((c) => c.id === currentChapterId) || null;
}

/* ---------- Toasts ---------- */
function toast(message, type = "info") {
  const container = document.getElementById("toast-container");
  const el = document.createElement("div");
  el.className = "toast " + type;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transform = "translateY(8px)";
    el.style.transition = "all 220ms ease";
    setTimeout(() => el.remove(), 260);
  }, 2200);
}

/* ---------- Modals ---------- */
function openModal({ title, body, actions = [], onMount }) {
  return new Promise((resolve) => {
    modalResolver = resolve;
    document.getElementById("modal-title").textContent = title;

    const bodyEl = document.getElementById("modal-body");
    bodyEl.innerHTML = "";
    if (typeof body === "string") {
      bodyEl.innerHTML = body;
    } else if (body instanceof Node) {
      bodyEl.appendChild(body);
    }

    const actionsEl = document.getElementById("modal-actions");
    actionsEl.innerHTML = "";
    actions.forEach((action) => {
      const btn = document.createElement("button");
      btn.className = "modal-btn " + (action.variant || "");
      btn.textContent = action.label;
      btn.addEventListener("click", () => closeModal(action.value));
      actionsEl.appendChild(btn);
    });

    document.getElementById("modal-root").classList.remove("hidden");
    if (typeof onMount === "function") onMount(bodyEl, actionsEl);
  });
}

function closeModal(result) {
  document.getElementById("modal-root").classList.add("hidden");
  const resolver = modalResolver;
  modalResolver = null;
  if (resolver) resolver(result);
}

function openPrompt({ title, placeholder = "", defaultValue = "", confirmText = "Save" }) {
  const wrap = document.createElement("div");
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = placeholder;
  input.value = defaultValue;
  wrap.appendChild(input);
  setTimeout(() => input.focus(), 50);

  return new Promise((resolve) => {
    openModal({
      title,
      body: wrap,
      actions: [
        { label: "Cancel", value: null, variant: "" },
        { label: confirmText, value: "__confirm__", variant: "primary" },
      ],
      onMount: (_body, _actions) => {
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter") closeModal("__confirm__");
        });
      },
    }).then((value) => {
      if (value === "__confirm__") resolve(input.value.trim());
      else resolve(null);
    });
  });
}

function openConfirm({ title, message, confirmText = "Confirm", danger = false }) {
  return openModal({
    title,
    body: `<p>${escapeHtml(message)}</p>`,
    actions: [
      { label: "Cancel", value: false, variant: "" },
      { label: confirmText, value: true, variant: danger ? "danger" : "primary" },
    ],
  });
}

/* ---------- Dashboard ---------- */
function renderDashboard(filter = "") {
  const list = document.getElementById("stories-list");
  const empty = document.getElementById("empty-stories");
  list.innerHTML = "";

  const q = filter.trim().toLowerCase();
  const stories = state.stories
    .filter((s) => {
      if (!q) return true;
      return (
        s.title.toLowerCase().includes(q) ||
        (s.description || "").toLowerCase().includes(q)
      );
    })
    .slice()
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  if (stories.length === 0) {
    empty.classList.remove("hidden");
    const emptyTitle = document.getElementById("empty-title");
    const emptyMessage = document.getElementById("empty-message");
    const emptyBtn = document.getElementById("btn-empty-create");
    if (state.stories.length === 0) {
      emptyTitle.textContent = "No stories yet";
      emptyMessage.textContent = "Start your first collaborative story with a friend.";
      emptyBtn.classList.remove("hidden");
    } else {
      emptyTitle.textContent = "No matches";
      emptyMessage.textContent = "Try a different search term.";
      emptyBtn.classList.add("hidden");
    }
    return;
  }
  empty.classList.add("hidden");

  stories.forEach((story) => {
    const card = document.createElement("div");
    card.className = "story-card";

    const chapterCount = story.chapters.length;
    const chapterLabel = chapterCount === 1 ? "1 chapter" : `${chapterCount} chapters`;
    const totalWords = story.chapters.reduce(
      (sum, ch) => sum + ch.paragraphs.reduce((s, p) => s + countWords(p.text), 0),
      0
    );

    card.innerHTML =
      `<h3>${escapeHtml(story.title)}</h3>` +
      `<p>${escapeHtml(story.description || "No description yet")}</p>` +
      `<div class="story-meta">` +
      `<span>${chapterLabel}</span>` +
      `<span class="dot"></span>` +
      `<span>${totalWords} words</span>` +
      `<span class="dot"></span>` +
      `<span>${relativeTime(story.updatedAt || story.createdAt || Date.now())}</span>` +
      `</div>`;

    const del = document.createElement("button");
    del.className = "btn-delete-card";
    del.title = "Delete story";
    del.setAttribute("aria-label", "Delete story");
    del.textContent = "✕";
    del.addEventListener("click", async (event) => {
      event.stopPropagation();
      const ok = await openConfirm({
        title: "Delete story?",
        message: `"${story.title}" and all its chapters will be permanently removed.`,
        confirmText: "Delete",
        danger: true,
      });
      if (!ok) return;
      state.stories = state.stories.filter((s) => s.id !== story.id);
      saveState();
      renderDashboard(document.getElementById("search-input").value);
      toast("Story deleted", "success");
    });

    card.appendChild(del);
    card.addEventListener("click", () => openStory(story.id));
    list.appendChild(card);
  });
}

/* ---------- Story view ---------- */
function leaveCurrentChapter() {
  const chapter = getCurrentChapter();
  if (chapter) snapshotChapter(chapter);
}

function openStory(storyId) {
  const story = state.stories.find((s) => s.id === storyId);
  if (!story) return;

  if (currentStoryId && currentStoryId !== storyId) {
    leaveCurrentChapter();
  }

  currentStoryId = storyId;
  document.getElementById("story-title").textContent = story.title;
  document.getElementById("story-desc").textContent = story.description || "";

  const alreadyActive = story.chapters.some((c) => c.id === currentChapterId);
  if (!alreadyActive) {
    currentChapterId = story.chapters[0] ? story.chapters[0].id : null;
  }

  document.getElementById("view-dashboard").classList.add("hidden");
  document.getElementById("view-story").classList.remove("hidden");
  document.body.classList.remove("focus-mode");
  document.getElementById("btn-exit-focus").classList.add("hidden");

  renderChapters();
  renderEditor();
}

function renderChapters() {
  const story = getCurrentStory();
  if (!story) return;
  const list = document.getElementById("chapters-list");
  list.innerHTML = "";

  story.chapters.forEach((chapter) => {
    const li = document.createElement("li");
    li.className = "chapter-item" + (chapter.id === currentChapterId ? " active" : "");
    li.textContent = chapter.title || "Untitled";
    li.title = chapter.title || "Untitled";
    li.addEventListener("click", () => {
      if (chapter.id === currentChapterId) return;
      leaveCurrentChapter();
      currentChapterId = chapter.id;
      renderChapters();
      renderEditor();
    });
    list.appendChild(li);
  });
}

function renderEditor() {
  const chapter = getCurrentChapter();
  if (!chapter) return;

  const titleInput = document.getElementById("chapter-title");
  if (titleInput.value !== (chapter.title || "")) {
    titleInput.value = chapter.title || "";
  }

  if (chapter.paragraphs.length === 0) {
    chapter.paragraphs.push({ author: currentAuthor, text: "" });
  }

  const editor = document.getElementById("editor");
  editor.innerHTML = "";

  chapter.paragraphs.forEach((para, idx) => {
    const wrap = document.createElement("div");
    wrap.className = "paragraph";
    wrap.style.borderLeftColor = AUTHOR_COLORS[para.author] || "#cbd5e1";

    const meta = document.createElement("div");
    meta.className = "paragraph-meta";
    meta.innerHTML =
      `<span class="author-dot" style="background:${
        AUTHOR_COLORS[para.author] || "#cbd5e1"
      }"></span>${AUTHOR_LABELS[para.author] || "Unknown"}`;

    const content = document.createElement("div");
    content.className = "paragraph-content";
    content.contentEditable = "true";
    content.dataset.index = String(idx);
    content.textContent = para.text || "";

    content.addEventListener("input", () => {
      const target = chapter.paragraphs[idx];
      if (!target) return;
      target.text = content.textContent;
      story_updated(chapter);
      updateWordCount();
      scheduleSave();
    });

    content.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        chapter.paragraphs.splice(idx + 1, 0, { author: currentAuthor, text: "" });
        story_updated(chapter);
        saveState();
        renderEditor();
        focusParagraph(idx + 1);
        return;
      }
      if (
        event.key === "Backspace" &&
        content.textContent === "" &&
        chapter.paragraphs.length > 1
      ) {
        event.preventDefault();
        chapter.paragraphs.splice(idx, 1);
        story_updated(chapter);
        saveState();
        renderEditor();
        focusParagraph(Math.max(0, idx - 1));
      }
    });

    wrap.appendChild(meta);
    wrap.appendChild(content);
    editor.appendChild(wrap);
  });

  updateWordCount();
  setSaveStatus("Saved", "saved");
}

function story_updated(chapter) {
  const story = getCurrentStory();
  if (story) story.updatedAt = Date.now();
  if (chapter) chapter.updatedAt = Date.now();
}

function focusParagraph(index) {
  const contents = document.querySelectorAll(".paragraph-content");
  const target = contents[index];
  if (!target) return;
  target.focus();
  const range = document.createRange();
  range.selectNodeContents(target);
  range.collapse(false);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

function updateWordCount() {
  const chapter = getCurrentChapter();
  const el = document.getElementById("word-count");
  if (!chapter || !el) return;
  const words = chapter.paragraphs.reduce((sum, p) => sum + countWords(p.text), 0);
  const minutes = Math.max(1, Math.ceil(words / WORDS_PER_MINUTE));
  el.textContent = `${words} ${words === 1 ? "word" : "words"} · ${minutes} min read`;
}

/* ---------- Version history ---------- */
function snapshotChapter(chapter) {
  if (!chapter) return;
  const sig = JSON.stringify({ t: chapter.title || "", p: chapter.paragraphs });
  const latest = chapter.history[0];
  if (latest && latest.sig === sig) return;
  chapter.history.unshift({
    sig,
    timestamp: Date.now(),
    title: chapter.title || "",
    paragraphs: JSON.parse(JSON.stringify(chapter.paragraphs)),
  });
  if (chapter.history.length > HISTORY_LIMIT) {
    chapter.history.length = HISTORY_LIMIT;
  }
  saveState();
}

function showHistory() {
  const chapter = getCurrentChapter();
  if (!chapter) return;
  snapshotChapter(chapter);

  const wrapper = document.createElement("div");
  const list = document.createElement("ul");
  list.className = "history-list";

  if (chapter.history.length === 0) {
    wrapper.innerHTML = "<p>No versions yet. Keep writing.</p>";
  } else {
    chapter.history.forEach((snap) => {
      const li = document.createElement("li");
      li.className = "history-item";

      const preview = (snap.paragraphs[0] && snap.paragraphs[0].text) || "(empty)";

      const meta = document.createElement("div");
      meta.className = "history-item-meta";
      meta.innerHTML =
        `<span class="history-preview">${escapeHtml(preview.slice(0, 60))}${preview.length > 60 ? "..." : ""}</span>` +
        `<span class="history-time">${new Date(snap.timestamp).toLocaleString()} · ${snap.paragraphs.reduce((s, p) => s + countWords(p.text), 0)} words</span>`;

      const restoreBtn = document.createElement("button");
      restoreBtn.className = "modal-btn";
      restoreBtn.textContent = "Restore";
      restoreBtn.addEventListener("click", async () => {
        const ok = await openConfirm({
          title: "Restore version?",
          message: "Current chapter content will be replaced by this snapshot.",
          confirmText: "Restore",
        });
        if (!ok) return;
        snapshotChapter(chapter);
        chapter.title = snap.title;
        chapter.paragraphs = JSON.parse(JSON.stringify(snap.paragraphs));
        story_updated(chapter);
        saveState();
        renderChapters();
        renderEditor();
        closeModal(null);
        toast("Version restored", "success");
      });

      li.appendChild(meta);
      li.appendChild(restoreBtn);
      list.appendChild(li);
    });
    wrapper.appendChild(list);
  }

  openModal({
    title: "Version History",
    body: wrapper,
    actions: [{ label: "Close", value: null, variant: "" }],
  });
}

/* ---------- Export ---------- */
function downloadFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportStory() {
  const story = getCurrentStory();
  if (!story) return;
  let md = `# ${story.title}\n\n`;
  if (story.description) md += `> ${story.description}\n\n`;
  story.chapters.forEach((ch, idx) => {
    md += `## ${ch.title || "Chapter " + (idx + 1)}\n\n`;
    ch.paragraphs.forEach((p) => {
      const label = AUTHOR_LABELS[p.author] || p.author;
      md += `**[${label}]** ${p.text}\n\n`;
    });
  });
  downloadFile(`${slugify(story.title)}.md`, md, "text/markdown");
  toast("Story exported", "success");
}

/* ---------- Theme ---------- */
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  writeStorage(THEME_KEY, theme);
}

function toggleTheme() {
  const current = document.documentElement.dataset.theme || "light";
  applyTheme(current === "dark" ? "light" : "dark");
}

/* ---------- Focus mode ---------- */
function toggleFocus() {
  const isOn = document.body.classList.toggle("focus-mode");
  document.getElementById("btn-exit-focus").classList.toggle("hidden", !isOn);
}

/* ---------- Event wiring ---------- */
document.getElementById("btn-new-story").addEventListener("click", createNewStory);
document.getElementById("btn-empty-create").addEventListener("click", createNewStory);

async function createNewStory() {
  const title = await openPrompt({
    title: "New Story",
    placeholder: "Story title",
    confirmText: "Create",
  });
  if (!title) return;

  const description = await openPrompt({
    title: "Description (optional)",
    placeholder: "A short one-liner...",
    confirmText: "Create",
  });

  const story = {
    id: uid(),
    title,
    description: description || "",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    chapters: [
      {
        id: uid(),
        title: "Chapter 1",
        paragraphs: [{ author: currentAuthor, text: "" }],
        history: [],
      },
    ],
  };
  state.stories.push(story);
  saveState();
  renderDashboard(document.getElementById("search-input").value);
  openStory(story.id);
  toast("Story created", "success");
}

document.getElementById("btn-back").addEventListener("click", () => {
  leaveCurrentChapter();
  document.getElementById("view-story").classList.add("hidden");
  document.getElementById("view-dashboard").classList.remove("hidden");
  document.body.classList.remove("focus-mode");
  document.getElementById("btn-exit-focus").classList.add("hidden");
  currentStoryId = null;
  currentChapterId = null;
  renderDashboard(document.getElementById("search-input").value);
});

document.getElementById("btn-new-chapter").addEventListener("click", () => {
  const story = getCurrentStory();
  if (!story) return;
  leaveCurrentChapter();
  const chapter = {
    id: uid(),
    title: `Chapter ${story.chapters.length + 1}`,
    paragraphs: [{ author: currentAuthor, text: "" }],
    history: [],
  };
  story.chapters.push(chapter);
  story.updatedAt = Date.now();
  currentChapterId = chapter.id;
  saveState();
  renderChapters();
  renderEditor();
  toast("Chapter added", "success");
});

document.getElementById("chapter-title").addEventListener("input", (event) => {
  const chapter = getCurrentChapter();
  if (!chapter) return;
  chapter.title = event.target.value;
  story_updated(chapter);
  scheduleSave();
  renderChapters();
});

document.getElementById("btn-add-paragraph").addEventListener("click", () => {
  const chapter = getCurrentChapter();
  if (!chapter) return;
  chapter.paragraphs.push({ author: currentAuthor, text: "" });
  story_updated(chapter);
  saveState();
  renderEditor();
  focusParagraph(chapter.paragraphs.length - 1);
});

document.getElementById("btn-history").addEventListener("click", showHistory);
document.getElementById("btn-export").addEventListener("click", exportStory);
document.getElementById("btn-focus").addEventListener("click", toggleFocus);
document.getElementById("btn-exit-focus").addEventListener("click", toggleFocus);
document.getElementById("btn-theme").addEventListener("click", toggleTheme);

document.getElementById("modal-close").addEventListener("click", () => closeModal(null));
document.getElementById("modal-root").addEventListener("click", (event) => {
  if (event.target.dataset.modalCancel === "true") closeModal(null);
});

document.getElementById("search-input").addEventListener("input", (event) => {
  renderDashboard(event.target.value);
});

document.querySelectorAll(".author-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    currentAuthor = btn.dataset.author;
    document.querySelectorAll(".author-btn").forEach((other) => {
      const active = other === btn;
      other.classList.toggle("active", active);
      other.setAttribute("aria-pressed", String(active));
    });
  });
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    if (!document.getElementById("modal-root").classList.contains("hidden")) {
      closeModal(null);
      return;
    }
    if (document.body.classList.contains("focus-mode")) {
      toggleFocus();
      return;
    }
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    saveState();
    toast("Saved", "success");
  }
});

window.addEventListener("beforeunload", () => {
  saveState();
});

/* ---------- Init ---------- */
(function init() {
  applyTheme(readStorage(THEME_KEY) || "light");
  renderDashboard();
})();