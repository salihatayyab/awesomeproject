const STORAGE_KEY = "storytogether_v1";
const THEME_KEY = "storytogether_theme";
const SAVE_DELAY_MS = 400;
const HISTORY_LIMIT = 20;
const WORDS_PER_MINUTE = 200;
const DAY_MS = 86400000;
const SYNC_CHANNEL = "storytogether_sync";
const SHARE_PREFIX = "#story=";
const DEFAULT_DAILY_GOAL = 300;
const RICH_TEXT_TAGS = new Set(["B", "STRONG", "I", "EM", "U", "UL", "OL", "LI", "BR", "DIV", "P"]);

const AUTHOR_COLORS = { you: "#3b82f6", friend: "#10b981" };
const AUTHOR_LABELS = { you: "You", friend: "Friend" };

let state = loadState();
let currentAuthor = "you";
let currentStoryId = null;
let currentChapterId = null;
let saveTimer = null;
let modalResolver = null;
let activeTag = "";
let syncChannel = null;
const CLIENT_ID = uid();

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
  if (!raw || !Array.isArray(raw.stories)) return normalizeState({ stories: [] });
  const now = Date.now();
  raw.stories.forEach((story) => {
    story.chapters = Array.isArray(story.chapters) ? story.chapters : [];
    story.createdAt = story.createdAt || now;
    story.updatedAt = story.updatedAt || now;
    story.tags = Array.isArray(story.tags) ? story.tags : [];
    story.notes = Array.isArray(story.notes) ? story.notes : [];
    story.chapters.forEach((ch) => {
      ch.paragraphs = Array.isArray(ch.paragraphs) ? ch.paragraphs : [];
      ch.history = Array.isArray(ch.history) ? ch.history : [];
      ch.paragraphs.forEach((p) => {
        p.comments = Array.isArray(p.comments) ? p.comments : [];
      });
    });
  });
  if (!raw.profiles || typeof raw.profiles !== "object") {
    raw.profiles = { you: { name: "You" }, friend: { name: "Friend" } };
  }
  raw.settings = raw.settings && typeof raw.settings === "object" ? raw.settings : {};
  if (!Number.isFinite(raw.settings.dailyGoal) || raw.settings.dailyGoal <= 0) {
    raw.settings.dailyGoal = DEFAULT_DAILY_GOAL;
  }
  raw.stats = raw.stats && typeof raw.stats === "object" ? raw.stats : {};
  raw.stats.days = raw.stats.days && typeof raw.stats.days === "object" ? raw.stats.days : {};
  if (!Number.isFinite(raw.stats.lastTotal)) raw.stats.lastTotal = 0;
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
  return normalizeState({ stories: [] });
}

function saveState() {
  trackDailyWords();
  writeStorage(STORAGE_KEY, JSON.stringify(state));
  setSaveStatus("Saved", "saved");
  broadcastState();
  renderGoalWidget();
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

function authorLabel(key) {
  const profile = state.profiles && state.profiles[key];
  return (profile && profile.name) || AUTHOR_LABELS[key] || "Unknown";
}

function dayKey(ts = Date.now()) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function totalStoryWords(story) {
  return story.chapters.reduce(
    (sum, ch) => sum + ch.paragraphs.reduce((s, p) => s + countWords(p.text), 0),
    0
  );
}

function parseTags(value) {
  return [...new Set(String(value).split(",").map((t) => t.trim().toLowerCase()).filter(Boolean))];
}

function sanitizeHtml(html) {
  const tpl = document.createElement("template");
  tpl.innerHTML = String(html || "");
  const clean = (node) => {
    Array.from(node.childNodes).forEach((child) => {
      if (child.nodeType === Node.TEXT_NODE) return;
      if (child.nodeType !== Node.ELEMENT_NODE) {
        child.remove();
        return;
      }
      if (child.tagName === "SCRIPT" || child.tagName === "STYLE") {
        child.remove();
        return;
      }
      if (!RICH_TEXT_TAGS.has(child.tagName)) {
        while (child.firstChild) node.insertBefore(child.firstChild, child);
        child.remove();
        clean(node);
        return;
      }
      Array.from(child.attributes).forEach((attr) => child.removeAttribute(attr.name));
      clean(child);
    });
  };
  clean(tpl.content);
  return tpl.innerHTML;
}

function htmlToMarkdown(html) {
  const tpl = document.createElement("template");
  tpl.innerHTML = sanitizeHtml(html);
  const convert = (node) =>
    Array.from(node.childNodes)
      .map((child) => {
        if (child.nodeType === Node.TEXT_NODE) return child.textContent;
        if (child.nodeType !== Node.ELEMENT_NODE) return "";
        const inner = convert(child);
        switch (child.tagName) {
          case "B":
          case "STRONG": return `**${inner}**`;
          case "I":
          case "EM": return `*${inner}*`;
          case "LI": return `\n- ${inner}`;
          case "BR": return "\n";
          case "DIV":
          case "P": return `\n${inner}`;
          default: return inner;
        }
      })
      .join("");
  return convert(tpl.content).replace(/\n{2,}/g, "\n").trim();
}

function encodeShare(story) {
  // escape/unescape makes btoa/atob safe for UTF-8 text
  return btoa(unescape(encodeURIComponent(JSON.stringify(story))));
}

function decodeShare(encoded) {
  return JSON.parse(decodeURIComponent(escape(atob(encoded))));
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
  renderTagFilter();
  renderGoalWidget();

  const q = filter.trim().toLowerCase();
  const stories = state.stories
    .filter((s) => {
      if (activeTag && !(s.tags || []).includes(activeTag)) return false;
      if (!q) return true;
      return (
        s.title.toLowerCase().includes(q) ||
        (s.description || "").toLowerCase().includes(q) ||
        (s.tags || []).some((t) => t.includes(q))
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
    const totalWords = totalStoryWords(story);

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

    if ((story.tags || []).length) {
      const tags = document.createElement("div");
      tags.className = "story-tags";
      story.tags.forEach((t) => {
        const chip = document.createElement("span");
        chip.className = "tag-chip";
        chip.textContent = t;
        tags.appendChild(chip);
      });
      card.appendChild(tags);
    }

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

/* ---------- Tags & writing goals ---------- */
function renderTagFilter() {
  const wrap = document.getElementById("tag-filter");
  if (!wrap) return;
  wrap.innerHTML = "";
  const tags = [...new Set(state.stories.flatMap((s) => s.tags || []))].sort();
  if (activeTag && !tags.includes(activeTag)) activeTag = "";
  wrap.classList.toggle("hidden", tags.length === 0);
  tags.forEach((tag) => {
    const chip = document.createElement("button");
    chip.className = "tag-chip" + (tag === activeTag ? " active" : "");
    chip.textContent = tag;
    chip.addEventListener("click", () => {
      activeTag = activeTag === tag ? "" : tag;
      renderDashboard(document.getElementById("search-input").value);
    });
    wrap.appendChild(chip);
  });
}

function trackDailyWords() {
  const total = state.stories.reduce((sum, s) => sum + totalStoryWords(s), 0);
  const delta = total - (state.stats.lastTotal || 0);
  if (delta > 0) {
    const key = dayKey();
    state.stats.days[key] = (state.stats.days[key] || 0) + delta;
  }
  state.stats.lastTotal = total;
}

function currentStreak() {
  const goal = state.settings.dailyGoal;
  let streak = 0;
  let ts = Date.now();
  if ((state.stats.days[dayKey(ts)] || 0) < goal) ts -= DAY_MS;
  while ((state.stats.days[dayKey(ts)] || 0) >= goal) {
    streak += 1;
    ts -= DAY_MS;
  }
  return streak;
}

function renderGoalWidget() {
  const wrap = document.getElementById("goal-widget");
  if (!wrap) return;
  const goal = state.settings.dailyGoal;
  const today = state.stats.days[dayKey()] || 0;
  const pct = Math.min(100, Math.round((today / goal) * 100));
  const streak = currentStreak();
  wrap.innerHTML =
    `<div class="goal-meta">` +
    `<span>Daily goal: ${today} / ${goal} words</span>` +
    `<span>${streak > 0 ? `🔥 ${streak}-day streak` : "No streak yet"}</span>` +
    `</div>` +
    `<div class="goal-bar"><div class="goal-fill" style="width:${pct}%"></div></div>`;
  const btn = document.createElement("button");
  btn.className = "btn-ghost small";
  btn.textContent = "Set goal";
  btn.addEventListener("click", promptDailyGoal);
  wrap.querySelector(".goal-meta").appendChild(btn);
}

async function promptDailyGoal() {
  const value = await openPrompt({
    title: "Daily word goal",
    placeholder: "e.g. 300",
    defaultValue: String(state.settings.dailyGoal),
    confirmText: "Save",
  });
  if (value === null) return;
  const goal = parseInt(value, 10);
  if (!Number.isFinite(goal) || goal <= 0) {
    toast("Enter a positive number", "error");
    return;
  }
  state.settings.dailyGoal = goal;
  saveState();
  toast("Goal updated", "success");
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
  renderNotes();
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
      }"></span>${authorLabel(para.author)}`;

    const commentBtn = document.createElement("button");
    commentBtn.className = "comment-btn";
    const commentCount = (para.comments || []).length;
    commentBtn.textContent = commentCount ? `💬 ${commentCount}` : "💬";
    commentBtn.title = "Comments";
    commentBtn.setAttribute("aria-label", "Comments");
    commentBtn.addEventListener("click", () => openComments(chapter, idx));
    meta.appendChild(commentBtn);

    const content = document.createElement("div");
    content.className = "paragraph-content";
    content.contentEditable = "true";
    content.dataset.index = String(idx);
    if (para.html) content.innerHTML = sanitizeHtml(para.html);
    else content.textContent = para.text || "";

    content.addEventListener("input", () => {
      const live = getCurrentChapter() || chapter;
      const target = live.paragraphs[idx];
      if (!target) return;
      target.text = content.textContent;
      target.html = sanitizeHtml(content.innerHTML);
      story_updated(live);
      updateWordCount();
      scheduleSave();
    });

    content.addEventListener("paste", (event) => {
      event.preventDefault();
      const text = (event.clipboardData || window.clipboardData).getData("text/plain");
      document.execCommand("insertText", false, text);
    });

    content.addEventListener("keydown", (event) => {
      const live = getCurrentChapter() || chapter;
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        live.paragraphs.splice(idx + 1, 0, { author: currentAuthor, text: "" });
        story_updated(live);
        saveState();
        renderEditor();
        focusParagraph(idx + 1);
        return;
      }
      if (
        event.key === "Backspace" &&
        content.textContent === "" &&
        live.paragraphs.length > 1
      ) {
        event.preventDefault();
        live.paragraphs.splice(idx, 1);
        story_updated(live);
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

/* ---------- Comments ---------- */
function openComments(chapter, index) {
  const para = chapter.paragraphs[index];
  if (!para) return;
  para.comments = para.comments || [];

  const wrap = document.createElement("div");
  const list = document.createElement("div");
  list.className = "comment-list";

  const renderList = () => {
    list.innerHTML = "";
    if (para.comments.length === 0) {
      list.innerHTML = "<p>No comments yet.</p>";
      return;
    }
    para.comments.forEach((comment) => {
      const item = document.createElement("div");
      item.className = "comment-item";
      const meta = document.createElement("div");
      meta.className = "comment-meta";
      meta.textContent = `${authorLabel(comment.author)} · ${relativeTime(comment.timestamp)}`;
      const text = document.createElement("div");
      text.className = "comment-text";
      text.textContent = comment.text;
      const del = document.createElement("button");
      del.className = "modal-btn";
      del.textContent = "✕";
      del.setAttribute("aria-label", "Delete comment");
      del.addEventListener("click", () => {
        para.comments = para.comments.filter((c) => c.id !== comment.id);
        story_updated(chapter);
        saveState();
        renderList();
        renderEditor();
      });
      item.appendChild(meta);
      item.appendChild(text);
      item.appendChild(del);
      list.appendChild(item);
    });
  };
  renderList();

  const form = document.createElement("div");
  form.className = "comment-form";
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = `Comment as ${authorLabel(currentAuthor)}...`;
  const addBtn = document.createElement("button");
  addBtn.className = "modal-btn primary";
  addBtn.textContent = "Add";
  const addComment = () => {
    const text = input.value.trim();
    if (!text) return;
    para.comments.push({ id: uid(), author: currentAuthor, text, timestamp: Date.now() });
    input.value = "";
    story_updated(chapter);
    saveState();
    renderList();
    renderEditor();
  };
  addBtn.addEventListener("click", addComment);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") addComment();
  });
  form.appendChild(input);
  form.appendChild(addBtn);

  wrap.appendChild(list);
  wrap.appendChild(form);
  openModal({
    title: "Paragraph comments",
    body: wrap,
    actions: [{ label: "Close", value: null, variant: "" }],
    onMount: () => input.focus(),
  });
}

/* ---------- Story notes (wiki) ---------- */
function renderNotes() {
  const story = getCurrentStory();
  if (!story) return;
  const list = document.getElementById("notes-list");
  if (!list) return;
  list.innerHTML = "";
  (story.notes || []).forEach((note) => {
    const li = document.createElement("li");
    li.className = "chapter-item";
    li.textContent = note.title || "Untitled note";
    li.title = note.title || "Untitled note";
    li.addEventListener("click", () => openNoteEditor(note));
    list.appendChild(li);
  });
}

function openNoteEditor(note) {
  const story = getCurrentStory();
  if (!story) return;
  const wrap = document.createElement("div");
  const title = document.createElement("input");
  title.type = "text";
  title.placeholder = "Note title (character, place...)";
  title.value = note.title || "";
  const text = document.createElement("textarea");
  text.placeholder = "Details, traits, plot points...";
  text.value = note.text || "";
  wrap.appendChild(title);
  wrap.appendChild(text);

  openModal({
    title: "Story note",
    body: wrap,
    actions: [
      { label: "Delete", value: "delete", variant: "danger" },
      { label: "Cancel", value: null, variant: "" },
      { label: "Save", value: "save", variant: "primary" },
    ],
    onMount: () => title.focus(),
  }).then((value) => {
    if (value === "delete") {
      story.notes = story.notes.filter((n) => n.id !== note.id);
      story_updated(null);
      saveState();
      renderNotes();
      toast("Note deleted", "success");
      return;
    }
    if (value !== "save") return;
    note.title = title.value.trim();
    note.text = text.value;
    story_updated(null);
    saveState();
    renderNotes();
    toast("Note saved", "success");
  });
}

/* ---------- Sharing & import ---------- */
function shareStory() {
  const story = getCurrentStory();
  if (!story) return;
  leaveCurrentChapter();
  const base = location.href.split("#")[0];
  const link = `${base}${SHARE_PREFIX}${encodeShare(story)}`;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(link).then(
      () => toast("Share link copied", "success"),
      () => promptShareLink(link)
    );
  } else {
    promptShareLink(link);
  }
}

function promptShareLink(link) {
  const wrap = document.createElement("div");
  const input = document.createElement("input");
  input.type = "text";
  input.value = link;
  input.readOnly = true;
  wrap.appendChild(input);
  openModal({
    title: "Copy share link",
    body: wrap,
    actions: [{ label: "Close", value: null, variant: "" }],
    onMount: () => input.select(),
  });
}

function addImportedStories(stories) {
  stories.forEach((story) => {
    if (state.stories.some((s) => s.id === story.id)) story.id = uid();
    state.stories.push(story);
  });
  saveState();
  renderDashboard(document.getElementById("search-input").value);
}

function importSharedStory() {
  if (!location.hash.startsWith(SHARE_PREFIX)) return;
  const encoded = location.hash.slice(SHARE_PREFIX.length);
  try {
    history.replaceState(null, "", location.pathname + location.search);
  } catch (err) {
    console.warn("Could not clear share hash", err);
  }
  let normalized;
  try {
    const story = decodeShare(encoded);
    normalized = normalizeState({ stories: [story] }).stories[0];
  } catch (err) {
    console.warn("Could not decode share link", err);
    toast("Invalid share link", "error");
    return;
  }
  if (!normalized || !normalized.title) {
    toast("Invalid share link", "error");
    return;
  }
  openConfirm({
    title: "Import shared story?",
    message: `"${normalized.title}" will be added to your stories.`,
    confirmText: "Import",
  }).then((ok) => {
    if (!ok) return;
    addImportedStories([normalized]);
    openStory(normalized.id);
    toast("Story imported", "success");
  });
}

function importBackupFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = normalizeState(JSON.parse(String(reader.result)));
      if (!parsed.stories.length) {
        toast("No stories in file", "error");
        return;
      }
      addImportedStories(parsed.stories);
      toast(`${parsed.stories.length} ${parsed.stories.length === 1 ? "story" : "stories"} imported`, "success");
    } catch (err) {
      console.warn("Could not import file", err);
      toast("Invalid backup file", "error");
    }
  };
  reader.readAsText(file);
}

/* ---------- Live sync (across open tabs) ---------- */
function broadcastState() {
  if (syncChannel) syncChannel.postMessage({ clientId: CLIENT_ID, state });
}

function initSync() {
  if (typeof BroadcastChannel === "undefined") return;
  syncChannel = new BroadcastChannel(SYNC_CHANNEL);
  syncChannel.addEventListener("message", (event) => {
    const data = event.data;
    if (!data || data.clientId === CLIENT_ID || !data.state) return;
    state = normalizeState(data.state);
    if (!document.getElementById("view-dashboard").classList.contains("hidden")) {
      renderDashboard(document.getElementById("search-input").value);
    }
    const editing = document.activeElement && document.activeElement.isContentEditable;
    if (currentStoryId && !editing) {
      if (!getCurrentStory()) {
        document.getElementById("btn-back").click();
        return;
      }
      renderChapters();
      renderNotes();
      renderEditor();
    }
    setSaveStatus("Synced", "saved");
  });
}

/* ---------- Profiles (local sign-in) ---------- */
function renderProfiles() {
  document.querySelectorAll(".author-btn").forEach((btn) => {
    const label = btn.querySelector(".author-label");
    if (label) label.textContent = authorLabel(btn.dataset.author);
    btn.title = `Write as ${authorLabel(btn.dataset.author)} — click again to rename`;
  });
}

async function renameProfile(key) {
  const name = await openPrompt({
    title: "Sign in / rename profile",
    placeholder: "Your name",
    defaultValue: authorLabel(key),
    confirmText: "Save",
  });
  if (!name) return;
  state.profiles[key] = { name };
  saveState();
  renderProfiles();
  renderEditor();
  toast(`Writing as ${name}`, "success");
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

async function exportStory() {
  const story = getCurrentStory();
  if (!story) return;
  const format = await openModal({
    title: "Export story",
    body: "<p>Choose a format. PDF opens the print dialog.</p>",
    actions: [
      { label: "Markdown", value: "md", variant: "" },
      { label: "Text", value: "txt", variant: "" },
      { label: "Word", value: "doc", variant: "" },
      { label: "PDF", value: "pdf", variant: "" },
      { label: "JSON", value: "json", variant: "primary" },
    ],
  });
  if (!format) return;
  const name = slugify(story.title);
  if (format === "md") {
    downloadFile(`${name}.md`, buildMarkdown(story), "text/markdown");
  } else if (format === "txt") {
    downloadFile(`${name}.txt`, buildPlainText(story), "text/plain");
  } else if (format === "doc") {
    downloadFile(`${name}.doc`, buildHtmlDocument(story), "application/msword");
  } else if (format === "pdf") {
    printStory(story);
    return;
  } else if (format === "json") {
    downloadFile(`${name}.json`, JSON.stringify({ stories: [story] }, null, 2), "application/json");
  }
  toast("Story exported", "success");
}

function buildMarkdown(story) {
  let md = `# ${story.title}\n\n`;
  if (story.description) md += `> ${story.description}\n\n`;
  story.chapters.forEach((ch, idx) => {
    md += `## ${ch.title || "Chapter " + (idx + 1)}\n\n`;
    ch.paragraphs.forEach((p) => {
      const body = p.html ? htmlToMarkdown(p.html) : p.text;
      md += `**[${authorLabel(p.author)}]** ${body}\n\n`;
    });
  });
  return md;
}

function buildPlainText(story) {
  let out = `${story.title}\n\n`;
  if (story.description) out += `${story.description}\n\n`;
  story.chapters.forEach((ch, idx) => {
    out += `${ch.title || "Chapter " + (idx + 1)}\n\n`;
    ch.paragraphs.forEach((p) => {
      out += `[${authorLabel(p.author)}] ${p.text}\n\n`;
    });
  });
  return out;
}

function buildHtmlDocument(story) {
  let body = `<h1>${escapeHtml(story.title)}</h1>`;
  if (story.description) body += `<p><em>${escapeHtml(story.description)}</em></p>`;
  story.chapters.forEach((ch, idx) => {
    body += `<h2>${escapeHtml(ch.title || "Chapter " + (idx + 1))}</h2>`;
    ch.paragraphs.forEach((p) => {
      const html = p.html ? sanitizeHtml(p.html) : escapeHtml(p.text);
      body += `<p><strong>[${escapeHtml(authorLabel(p.author))}]</strong> ${html}</p>`;
    });
  });
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${escapeHtml(story.title)}</title></head><body>${body}</body></html>`;
}

function printStory(story) {
  const win = window.open("", "_blank");
  if (!win) {
    toast("Allow pop-ups to export PDF", "error");
    return;
  }
  win.document.write(buildHtmlDocument(story));
  win.document.close();
  win.focus();
  win.print();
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

  const tagsInput = await openPrompt({
    title: "Tags (optional, comma separated)",
    placeholder: "fantasy, adventure",
    confirmText: "Create",
  });

  const story = {
    id: uid(),
    title,
    description: description || "",
    tags: parseTags(tagsInput || ""),
    notes: [],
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

async function editStoryDetails() {
  const story = getCurrentStory();
  if (!story) return;
  const title = await openPrompt({
    title: "Story title",
    defaultValue: story.title,
    confirmText: "Next",
  });
  if (!title) return;
  const description = await openPrompt({
    title: "Description",
    defaultValue: story.description || "",
    confirmText: "Next",
  });
  if (description === null) return;
  const tags = await openPrompt({
    title: "Tags (comma separated)",
    defaultValue: (story.tags || []).join(", "),
    confirmText: "Save",
  });
  if (tags === null) return;
  story.title = title;
  story.description = description;
  story.tags = parseTags(tags);
  story_updated(null);
  saveState();
  document.getElementById("story-title").textContent = story.title;
  document.getElementById("story-desc").textContent = story.description || "";
  toast("Story updated", "success");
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
document.getElementById("btn-share").addEventListener("click", shareStory);
document.getElementById("btn-edit-story").addEventListener("click", editStoryDetails);
document.getElementById("btn-new-note").addEventListener("click", () => {
  const story = getCurrentStory();
  if (!story) return;
  const note = { id: uid(), title: "", text: "" };
  story.notes.push(note);
  story_updated(null);
  saveState();
  renderNotes();
  openNoteEditor(note);
});
document.getElementById("btn-import").addEventListener("click", () => {
  document.getElementById("import-file").click();
});
document.getElementById("import-file").addEventListener("change", (event) => {
  const file = event.target.files[0];
  if (file) importBackupFile(file);
  event.target.value = "";
});
document.querySelectorAll(".rt-btn").forEach((btn) => {
  btn.addEventListener("mousedown", (event) => event.preventDefault());
  btn.addEventListener("click", () => {
    document.execCommand(btn.dataset.cmd, false, null);
  });
});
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
    if (btn.classList.contains("active")) {
      renameProfile(btn.dataset.author);
      return;
    }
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
  document.execCommand("styleWithCSS", false, false);
  state.stats.lastTotal = state.stories.reduce((sum, s) => sum + totalStoryWords(s), 0);
  renderProfiles();
  renderDashboard();
  initSync();
  importSharedStory();
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch((err) => {
      console.warn("Service worker registration failed", err);
    });
  }
})();