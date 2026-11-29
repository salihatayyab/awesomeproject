const STORAGE_KEY = "storytogether_v1";
const SAVE_DELAY_MS = 400;

const AUTHOR_COLORS = { you: "#3b82f6", friend: "#10b981" };
const AUTHOR_LABELS = { you: "You", friend: "Friend" };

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

let state = loadState();
let currentAuthor = "you";
let currentStoryId = null;
let currentChapterId = null;
let saveTimer = null;

function loadState() {
  const raw = readStorage(STORAGE_KEY);
  if (raw) {
    try {
      return JSON.parse(raw);
    } catch (err) {
      console.warn("Could not parse saved state", err);
    }
  }
  return { stories: [] };
}

function saveState() {
  writeStorage(STORAGE_KEY, JSON.stringify(state));
  const status = document.getElementById("save-status");
  if (status) {
    status.textContent = "Saved";
    status.classList.remove("saving");
  }
}

function scheduleSave() {
  const status = document.getElementById("save-status");
  if (status) {
    status.textContent = "Saving...";
    status.classList.add("saving");
  }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveState, SAVE_DELAY_MS);
}

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
  });
}

function getCurrentStory() {
  return state.stories.find((s) => s.id === currentStoryId) || null;
}

function getCurrentChapter() {
  const story = getCurrentStory();
  if (!story) return null;
  return story.chapters.find((c) => c.id === currentChapterId) || null;
}

function renderDashboard() {
  const list = document.getElementById("stories-list");
  const empty = document.getElementById("empty-stories");
  list.innerHTML = "";

  if (state.stories.length === 0) {
    empty.classList.remove("hidden");
    return;
  }
  empty.classList.add("hidden");

  state.stories.forEach((story) => {
    const card = document.createElement("div");
    card.className = "story-card";

    const chapterCount = story.chapters.length;
    const chapterLabel = chapterCount === 1 ? "1 chapter" : `${chapterCount} chapters`;

    card.innerHTML =
      `<h3>${escapeHtml(story.title)}</h3>` +
      `<p>${escapeHtml(story.description || "No description yet")}</p>` +
      `<div class="story-meta">${chapterLabel}</div>`;

    const del = document.createElement("button");
    del.className = "btn-delete";
    del.title = "Delete story";
    del.textContent = "×";
    del.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!confirm(`Delete "${story.title}"? This cannot be undone.`)) return;
      state.stories = state.stories.filter((s) => s.id !== story.id);
      saveState();
      renderDashboard();
    });

    card.appendChild(del);
    card.addEventListener("click", () => openStory(story.id));
    list.appendChild(card);
  });
}

function openStory(storyId) {
  const story = state.stories.find((s) => s.id === storyId);
  if (!story) return;

  currentStoryId = storyId;
  document.getElementById("story-title").textContent = story.title;
  document.getElementById("story-desc").textContent = story.description || "";

  const alreadyActive = story.chapters.some((c) => c.id === currentChapterId);
  if (!alreadyActive) {
    currentChapterId = story.chapters[0] ? story.chapters[0].id : null;
  }

  document.getElementById("view-dashboard").classList.add("hidden");
  document.getElementById("view-story").classList.remove("hidden");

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
    li.addEventListener("click", () => {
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
    content.textContent = para.text;

    content.addEventListener("input", () => {
      const target = chapter.paragraphs[idx];
      if (target) {
        target.text = content.textContent;
        scheduleSave();
      }
    });

    content.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        chapter.paragraphs.splice(idx + 1, 0, { author: currentAuthor, text: "" });
        saveState();
        renderEditor();
        const contents = document.querySelectorAll(".paragraph-content");
        if (contents[idx + 1]) contents[idx + 1].focus();
        return;
      }
      if (event.key === "Backspace" && content.textContent === "" && chapter.paragraphs.length > 1) {
        event.preventDefault();
        chapter.paragraphs.splice(idx, 1);
        saveState();
        renderEditor();
        const contents = document.querySelectorAll(".paragraph-content");
        const target = contents[Math.max(0, idx - 1)];
        if (target) target.focus();
      }
    });

    wrap.appendChild(meta);
    wrap.appendChild(content);
    editor.appendChild(wrap);
  });
}

document.getElementById("btn-new-story").addEventListener("click", () => {
  const title = prompt("Story title:");
  if (!title || !title.trim()) return;
  const description = prompt("Short description (optional):") || "";

  const story = {
    id: uid(),
    title: title.trim(),
    description: description.trim(),
    chapters: [
      {
        id: uid(),
        title: "Chapter 1",
        paragraphs: [{ author: currentAuthor, text: "" }],
      },
    ],
  };
  state.stories.push(story);
  saveState();
  renderDashboard();
  openStory(story.id);
});

document.getElementById("btn-back").addEventListener("click", () => {
  document.getElementById("view-story").classList.add("hidden");
  document.getElementById("view-dashboard").classList.remove("hidden");
  currentStoryId = null;
  currentChapterId = null;
  renderDashboard();
});

document.getElementById("btn-new-chapter").addEventListener("click", () => {
  const story = getCurrentStory();
  if (!story) return;
  const nextNumber = story.chapters.length + 1;
  const chapter = {
    id: uid(),
    title: `Chapter ${nextNumber}`,
    paragraphs: [{ author: currentAuthor, text: "" }],
  };
  story.chapters.push(chapter);
  currentChapterId = chapter.id;
  saveState();
  renderChapters();
  renderEditor();
});

document.getElementById("chapter-title").addEventListener("input", (event) => {
  const chapter = getCurrentChapter();
  if (!chapter) return;
  chapter.title = event.target.value;
  scheduleSave();
  renderChapters();
});

document.getElementById("btn-add-paragraph").addEventListener("click", () => {
  const chapter = getCurrentChapter();
  if (!chapter) return;
  chapter.paragraphs.push({ author: currentAuthor, text: "" });
  saveState();
  renderEditor();
  const contents = document.querySelectorAll(".paragraph-content");
  const last = contents[contents.length - 1];
  if (last) last.focus();
});

document.querySelectorAll(".author-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    currentAuthor = btn.dataset.author;
    document.querySelectorAll(".author-btn").forEach((other) => {
      other.classList.toggle("active", other === btn);
    });
  });
});

renderDashboard();