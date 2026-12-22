// ------------------------------
// 基本設定
// ------------------------------

const MAX_MESSAGE_LENGTH = 140;
const MAX_RECORDING_SECONDS = 15;

// PDFに合わせた横長の見開き
const BOOK_WIDTH = 880;
const BOOK_HEIGHT = 304;
const BOOK_STAGE_PADDING = 28;

const $ = id => document.getElementById(id);

let db = null;
let postsCache = [];
let postsLoaded = false;
let loadVersion = 0;

let recording = false;
let recordingBusy = false;
let saving = false;

let mediaRecorder = null;
let mediaStream = null;
let audioContext = null;
let analyserNode = null;
let sourceNode = null;
let waveformData = null;

let audioChunks = [];
let recordedBlob = null;
let previewAudioURL = null;

let recordingStartTime = 0;
let timerInterval = null;
let recordingLimitTimeout = null;
let waveformAnimationId = null;

let timelineURLs = [];
let bookURLs = [];
let bookAudioURL = null;

let bookPages = [];
let currentSpread = -1;
let timelineFilterInitialized = false;

// ------------------------------
// HTML要素
// ------------------------------

const messageInput = $("messageInput");
const messageCount = $("messageCount");
const photoInput = $("photoInput");

const recordBtn = $("recordBtn");
const stopBtn = $("stopBtn");
const saveBtn = $("saveBtn");

const audioStatus = $("audioStatus");
const audioPreview = $("audioPreview");
const recordingTime = $("recordingTime");

const waveform = $("waveform");
const waveformContext = waveform.getContext("2d");

const timeline = $("timeline");
const timelineYear = $("timelineYear");
const timelineMonth = $("timelineMonth");

const menuBtn = $("menuBtn");
const closeMenuBtn = $("closeMenuBtn");
const sideMenu = $("sideMenu");
const menuOverlay = $("menuOverlay");
const mainContent = $("mainContent");

const nightModeBtn = $("nightModeBtn");
const nightModeStatus = $("nightModeStatus");

const bookDialog = $("bookDialog");
const bookSpread = $("bookSpread");
const bookAudioPlayer = $("bookAudioPlayer");

const bookStage = document.querySelector(".bookStage");
const bookObject = document.querySelector(".bookObject");

// ------------------------------
// 共通処理
// ------------------------------

function createElement(tag, className, text) {
  const element = document.createElement(tag);

  if (className) {
    element.className = className;
  }

  if (text !== undefined) {
    element.textContent = text;
  }

  return element;
}

function updateControls() {
  recordBtn.disabled = recordingBusy || saving;
  stopBtn.disabled = !recording;
  saveBtn.disabled = !db || recordingBusy || saving;

  messageInput.disabled = saving;
  photoInput.disabled = saving;

  document.querySelector(".recorder")
    .classList.toggle("isRecording", recording);
}

function getAudioBlob(post) {
  if (post.audio instanceof Blob) {
    return post.audio;
  }

  return new Blob([post.audio], {
    type: post.audioType || "audio/webm"
  });
}

function getPostDate(post) {
  return new Date(
    typeof post.id === "number"
      ? post.id
      : Date.parse(post.createdAt)
  );
}

function getBookDate(post) {
  const date = getPostDate(post);

  if (Number.isNaN(date.getTime())) {
    return post.createdAt || "";
  }

  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")
  ].join(".");
}

// ------------------------------
// 文字数・写真
// ------------------------------

function updateMessageCount() {
  const characters = Array.from(messageInput.value);

  if (characters.length > MAX_MESSAGE_LENGTH) {
    messageInput.value = characters
      .slice(0, MAX_MESSAGE_LENGTH)
      .join("");
  }

  const count = Array.from(messageInput.value).length;

  messageCount.textContent =
    `${count} / ${MAX_MESSAGE_LENGTH}`;

  messageCount.classList.toggle(
    "atLimit",
    count >= MAX_MESSAGE_LENGTH
  );
}

messageInput.addEventListener("input", event => {
  if (!event.isComposing) {
    updateMessageCount();
  }
});

messageInput.addEventListener(
  "compositionend",
  updateMessageCount
);

photoInput.addEventListener("change", () => {
  if (photoInput.files.length > 1) {
    photoInput.value = "";
    alert("写真は1枚だけ選択してください");
  }
});

// ------------------------------
// 記録用データベース
// 既存データと同じ名前を使用
// ------------------------------

function openDB() {
  let request;

  try {
    request = indexedDB.open("MemoryTimelineDB", 1);
  } catch (error) {
    console.error(error);
    alert("保存機能を利用できません");
    return;
  }

  request.onupgradeneeded = event => {
    const database = event.target.result;

    if (!database.objectStoreNames.contains("posts")) {
      database.createObjectStore("posts", {
        keyPath: "id"
      });
    }
  };

  request.onsuccess = event => {
    db = event.target.result;

    db.onversionchange = () => {
      db.close();
      db = null;
      postsLoaded = false;
      updateControls();
    };

    updateControls();
    loadPosts();
  };

  request.onerror = () => {
    alert("データベースを開けませんでした");
  };
}

// ------------------------------
// 録音
// ------------------------------

function getRecorderOptions() {
  if (
    typeof MediaRecorder.isTypeSupported !== "function"
  ) {
    return null;
  }

  const types = [
    "audio/mp4",
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/ogg;codecs=opus"
  ];

  for (const mimeType of types) {
    if (MediaRecorder.isTypeSupported(mimeType)) {
      return { mimeType };
    }
  }

  return null;
}

recordBtn.onclick = async () => {
  if (recordingBusy || saving) {
    return;
  }

  if (
    !navigator.mediaDevices?.getUserMedia ||
    !window.MediaRecorder
  ) {
    alert("録音に対応したブラウザで開いてください");
    return;
  }

  recordingBusy = true;
  updateControls();

  audioStatus.textContent = "マイクを準備中...";

  try {
    clearRecordedAudio();
    recordingTime.textContent = "00:00";

    mediaStream =
      await navigator.mediaDevices.getUserMedia({
        audio: true
      });

    if (document.hidden) {
      stopRecordingResources();
      audioStatus.textContent = "音声なし";
      return;
    }

    const AudioContextClass =
      window.AudioContext || window.webkitAudioContext;

    audioContext = new AudioContextClass();

    if (audioContext.state === "suspended") {
      await audioContext.resume();
    }

    sourceNode =
      audioContext.createMediaStreamSource(mediaStream);

    analyserNode = audioContext.createAnalyser();
    analyserNode.fftSize = 256;

    sourceNode.connect(analyserNode);

    waveformData =
      new Uint8Array(analyserNode.fftSize);

    audioChunks = [];

    const options = getRecorderOptions();

    const recorder = options
      ? new MediaRecorder(mediaStream, options)
      : new MediaRecorder(mediaStream);

    mediaRecorder = recorder;

    let failed = false;

    recorder.ondataavailable = event => {
      if (event.data && event.data.size > 0) {
        audioChunks.push(event.data);
      }
    };

    recorder.onerror = event => {
      failed = true;
      console.error(event.error);

      audioStatus.textContent = "録音に失敗しました";
      clearRecordedAudio();
      stopRecordingResources();
    };

    recorder.onstop = () => {
      try {
        if (failed) {
          clearRecordedAudio();
          return;
        }

        const blob = new Blob(audioChunks, {
          type:
            recorder.mimeType ||
            audioChunks[0]?.type ||
            "audio/webm"
        });

        if (!blob.size) {
          audioStatus.textContent =
            "音声を録音できませんでした";
          return;
        }

        recordedBlob = blob;
        showAudioPreview(blob);

        audioStatus.textContent = "音声あり";
      } catch (error) {
        console.error(error);
        clearRecordedAudio();

        audioStatus.textContent =
          "音声の処理に失敗しました";
      } finally {
        stopRecordingResources();
      }
    };

    recorder.start();
    recording = true;

    audioStatus.textContent = "録音中...（最大15秒）";

    startRecordingTimer();

    recordingLimitTimeout = setTimeout(
      stopRecording,
      MAX_RECORDING_SECONDS * 1000
    );

    updateControls();
    drawWaveform();
  } catch (error) {
    console.error(error);

    stopRecordingResources();
    audioStatus.textContent = "音声なし";

    if (error.name === "NotAllowedError") {
      alert("マイクの使用を許可してください");
    } else if (error.name === "NotFoundError") {
      alert("マイクが見つかりません");
    } else {
      alert("録音を開始できませんでした");
    }
  }
};

function stopRecording() {
  if (
    !recording ||
    !mediaRecorder ||
    mediaRecorder.state === "inactive"
  ) {
    return;
  }

  updateRecordingTime();
  recording = false;

  audioStatus.textContent = "録音を処理中...";

  stopRecordingTimer();
  stopWaveform();
  updateControls();

  try {
    mediaRecorder.stop();
  } catch (error) {
    console.error(error);
    stopRecordingResources();

    audioStatus.textContent = "録音に失敗しました";
  }
}

stopBtn.onclick = stopRecording;

// ------------------------------
// タイマー
// ------------------------------

function startRecordingTimer() {
  stopRecordingTimer();

  recordingStartTime = performance.now();
  updateRecordingTime();

  timerInterval = setInterval(() => {
    updateRecordingTime();

    if (
      performance.now() - recordingStartTime >=
      MAX_RECORDING_SECONDS * 1000
    ) {
      stopRecording();
    }
  }, 100);
}

function updateRecordingTime() {
  const seconds = Math.min(
    MAX_RECORDING_SECONDS,
    Math.floor(
      (performance.now() - recordingStartTime) / 1000
    )
  );

  recordingTime.textContent =
    "00:" + String(seconds).padStart(2, "0");
}

function stopRecordingTimer() {
  if (timerInterval !== null) {
    clearInterval(timerInterval);
    timerInterval = null;
  }

  if (recordingLimitTimeout !== null) {
    clearTimeout(recordingLimitTimeout);
    recordingLimitTimeout = null;
  }
}

// ------------------------------
// 波形
// ------------------------------

function resizeWaveform() {
  const ratio = window.devicePixelRatio || 1;

  const width = Math.max(
    1,
    Math.floor(waveform.clientWidth * ratio)
  );

  const height = Math.max(
    1,
    Math.floor(waveform.clientHeight * ratio)
  );

  if (
    waveform.width !== width ||
    waveform.height !== height
  ) {
    waveform.width = width;
    waveform.height = height;
  }

  waveformContext.setTransform(
    ratio, 0, 0, ratio, 0, 0
  );
}

function drawWaveform() {
  if (!recording || !analyserNode || !waveformData) {
    return;
  }

  resizeWaveform();

  const width = waveform.clientWidth;
  const height = waveform.clientHeight;

  waveformContext.clearRect(0, 0, width, height);
  analyserNode.getByteTimeDomainData(waveformData);

  waveformContext.beginPath();
  waveformContext.lineWidth = 2;

  waveformContext.strokeStyle =
    document.body.classList.contains("nightMode")
      ? "#acd5e7"
      : "#37738e";

  waveformData.forEach((value, index) => {
    const x =
      index * width / (waveformData.length - 1);

    const y = (value / 128) * height / 2;

    if (!index) {
      waveformContext.moveTo(x, y);
    } else {
      waveformContext.lineTo(x, y);
    }
  });

  waveformContext.stroke();

  waveformAnimationId =
    requestAnimationFrame(drawWaveform);
}

function stopWaveform() {
  if (waveformAnimationId !== null) {
    cancelAnimationFrame(waveformAnimationId);
    waveformAnimationId = null;
  }

  resizeWaveform();

  const width = waveform.clientWidth;
  const height = waveform.clientHeight;

  waveformContext.clearRect(0, 0, width, height);
  waveformContext.beginPath();
  waveformContext.lineWidth = 1;

  waveformContext.strokeStyle =
    document.body.classList.contains("nightMode")
      ? "#496575"
      : "#bfd7e2";

  waveformContext.moveTo(0, height / 2);
  waveformContext.lineTo(width, height / 2);
  waveformContext.stroke();
}

// ------------------------------
// 録音プレビュー
// ------------------------------

function showAudioPreview(blob) {
  audioPreview.pause();
  audioPreview.removeAttribute("src");
  audioPreview.load();

  if (previewAudioURL) {
    URL.revokeObjectURL(previewAudioURL);
  }

  previewAudioURL = URL.createObjectURL(blob);
  audioPreview.src = previewAudioURL;
  audioPreview.hidden = false;
}

function clearRecordedAudio() {
  recordedBlob = null;
  audioChunks = [];

  audioPreview.pause();
  audioPreview.removeAttribute("src");
  audioPreview.load();
  audioPreview.hidden = true;

  if (previewAudioURL) {
    URL.revokeObjectURL(previewAudioURL);
    previewAudioURL = null;
  }
}

function stopRecordingResources() {
  recording = false;

  stopRecordingTimer();
  stopWaveform();

  if (sourceNode) {
    try {
      sourceNode.disconnect();
    } catch (error) {
      console.error(error);
    }

    sourceNode = null;
  }

  if (mediaStream) {
    mediaStream.getTracks().forEach(track => {
      track.stop();
    });

    mediaStream = null;
  }

  if (audioContext) {
    const context = audioContext;
    audioContext = null;

    if (context.state !== "closed") {
      context.close().catch(console.error);
    }
  }

  analyserNode = null;
  waveformData = null;
  mediaRecorder = null;
  recordingBusy = false;

  updateControls();
}

// ------------------------------
// 記録の保存
// ------------------------------

saveBtn.onclick = async () => {
  if (saving || recordingBusy) {
    return;
  }

  if (!db) {
    alert("データベースの準備中です");
    return;
  }

  if (
    Array.from(messageInput.value).length >
    MAX_MESSAGE_LENGTH
  ) {
    alert("140文字以内で入力してください");
    return;
  }

  if (photoInput.files.length > 1) {
    alert("写真は1枚だけ選択してください");
    return;
  }

  const message = messageInput.value.trim();
  const photo = photoInput.files[0] || null;
  const audioBlob = recordedBlob;

  if (!message && !photo && !audioBlob) {
    alert("保存する内容がありません");
    return;
  }

  saving = true;
  updateControls();

  try {
    const post = {
      id: Date.now(),
      createdAt: new Date().toLocaleString(),
      message,
      photos: photo ? [photo] : [],
      audio: audioBlob
        ? await audioBlob.arrayBuffer()
        : null,
      audioType: audioBlob ? audioBlob.type : null
    };

    await new Promise((resolve, reject) => {
      const tx = db.transaction("posts", "readwrite");

      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);

      tx.onabort = () => {
        reject(
          tx.error || new Error("保存に失敗しました")
        );
      };

      tx.objectStore("posts").add(post);
    });

    messageInput.value = "";
    photoInput.value = "";

    updateMessageCount();
    clearRecordedAudio();

    recordingTime.textContent = "00:00";
    audioStatus.textContent = "音声なし";

    selectTimelineDate(getPostDate(post));

    stopWaveform();
    loadPosts();
  } catch (error) {
    console.error(error);
    alert("保存できませんでした");
  } finally {
    saving = false;
    updateControls();
  }
};

// ------------------------------
// 年月選択
// ------------------------------

function updateTimelineFilters() {
  const now = new Date();

  const latest = postsCache.length
    ? getPostDate(postsCache[0])
    : now;

  const initial = Number.isNaN(latest.getTime())
    ? now
    : latest;

  const year = timelineFilterInitialized
    ? Number(timelineYear.value)
    : initial.getFullYear();

  const month = timelineFilterInitialized
    ? Number(timelineMonth.value)
    : initial.getMonth() + 1;

  const years = new Set([
    now.getFullYear(),
    year
  ]);

  postsCache.forEach(post => {
    const date = getPostDate(post);

    if (!Number.isNaN(date.getTime())) {
      years.add(date.getFullYear());
    }
  });

  timelineYear.replaceChildren();

  [...years]
    .sort((a, b) => b - a)
    .forEach(value => {
      const option = createElement(
        "option", "", `${value}年`
      );

      option.value = String(value);
      timelineYear.appendChild(option);
    });

  timelineMonth.replaceChildren();

  for (let value = 1; value <= 12; value++) {
    const option = createElement(
      "option", "", `${value}月`
    );

    option.value = String(value);
    timelineMonth.appendChild(option);
  }

  timelineYear.value = String(year);
  timelineMonth.value = String(month);

  timelineFilterInitialized = true;
}

function selectTimelineDate(date) {
  if (Number.isNaN(date.getTime())) {
    return;
  }

  if (!timelineFilterInitialized) {
    updateTimelineFilters();
  }

  const year = String(date.getFullYear());

  const exists = Array.from(timelineYear.options)
    .some(option => option.value === year);

  if (!exists) {
    const option = createElement(
      "option", "", `${year}年`
    );

    option.value = year;
    timelineYear.appendChild(option);
  }

  timelineYear.value = year;
  timelineMonth.value = String(date.getMonth() + 1);
}

timelineYear.addEventListener("change", renderTimeline);
timelineMonth.addEventListener("change", renderTimeline);

// ------------------------------
// タイムライン
// ------------------------------

function clearTimeline() {
  timeline.querySelectorAll("audio").forEach(audio => {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  });

  timeline.replaceChildren();

  timelineURLs.forEach(url => {
    URL.revokeObjectURL(url);
  });

  timelineURLs = [];
}

function loadPosts() {
  if (!db) {
    return;
  }

  postsLoaded = false;

  const version = ++loadVersion;

  const request = db
    .transaction("posts", "readonly")
    .objectStore("posts")
    .getAll();

  request.onsuccess = () => {
    if (version !== loadVersion) {
      return;
    }

    postsCache = request.result.slice().sort(
      (a, b) => Number(b.id) - Number(a.id)
    );

    postsLoaded = true;

    renderTimeline();
    handleAudioHash();
  };

  request.onerror = () => {
    alert("記録を読み込めませんでした");
  };
}

function renderTimeline() {
  clearTimeline();
  updateTimelineFilters();

  const filtered = postsCache.filter(post => {
    const date = getPostDate(post);

    return (
      date.getFullYear() === Number(timelineYear.value) &&
      date.getMonth() + 1 === Number(timelineMonth.value)
    );
  });

  $("postCount").textContent =
    filtered.length === 1
      ? "1 memory"
      : `${filtered.length} memories`;

  if (!filtered.length) {
    timeline.appendChild(
      createElement(
        "p",
        "emptyTimeline",
        postsCache.length
          ? "この月の思い出はまだありません。"
          : "最初の思い出を残してみましょう。"
      )
    );

    return;
  }

  filtered.forEach(post => {
    const card = createElement("article", "card");
    card.id = `memory-${post.id}`;

    card.appendChild(
      createElement("div", "date", post.createdAt)
    );

    const content = createElement(
      "div", "memoryContent"
    );

    const photos = (
      Array.isArray(post.photos) ? post.photos : []
    ).filter(photo => photo instanceof Blob);

    if (photos.length) {
      const photoArea = createElement(
        "div", "memoryPhotos"
      );

      photos.forEach((photo, index) => {
        const image = createElement("img");
        const url = URL.createObjectURL(photo);

        timelineURLs.push(url);

        image.src = url;
        image.alt = `思い出の写真 ${index + 1}`;
        image.loading = "lazy";

        photoArea.appendChild(image);
      });

      content.appendChild(photoArea);
    } else {
      content.classList.add("withoutPhoto");
    }

    if (post.message) {
      content.appendChild(
        createElement("p", "message", post.message)
      );
    } else {
      content.classList.add("withoutMessage");
    }

    card.appendChild(content);

    if (post.audio) {
      const audio = createElement("audio");
      const url = URL.createObjectURL(
        getAudioBlob(post)
      );

      timelineURLs.push(url);

      audio.src = url;
      audio.controls = true;
      audio.preload = "metadata";
      audio.setAttribute(
        "aria-label",
        "この思い出の音声"
      );

      card.appendChild(audio);
    }

    const button = createElement(
      "button", "deleteBtn", "削除"
    );

    button.type = "button";
    button.onclick = () => deletePost(post.id, button);

    card.appendChild(button);
    timeline.appendChild(card);
  });
}

function deletePost(id, button) {
  if (!db) {
    return;
  }

  button.disabled = true;

  try {
    const tx = db.transaction("posts", "readwrite");

    tx.objectStore("posts").delete(id);
    tx.oncomplete = loadPosts;

    tx.onabort = () => {
      button.disabled = false;
      alert("削除できませんでした");
    };
  } catch (error) {
    console.error(error);
    button.disabled = false;
    alert("削除できませんでした");
  }
}

// ------------------------------
// メニュー
// ------------------------------

function openSideMenu() {
  sideMenu.inert = false;

  sideMenu.classList.add("open");
  menuOverlay.classList.add("show");
  document.body.classList.add("menuOpen");

  menuBtn.setAttribute("aria-expanded", "true");
  sideMenu.setAttribute("aria-hidden", "false");

  mainContent.inert = true;
  closeMenuBtn.focus();
}

function closeSideMenu() {
  if (!sideMenu.classList.contains("open")) {
    return;
  }

  mainContent.inert = false;
  menuBtn.focus();

  sideMenu.classList.remove("open");
  menuOverlay.classList.remove("show");
  document.body.classList.remove("menuOpen");

  menuBtn.setAttribute("aria-expanded", "false");
  sideMenu.setAttribute("aria-hidden", "true");

  sideMenu.inert = true;
}

menuBtn.onclick = openSideMenu;
closeMenuBtn.onclick = closeSideMenu;
menuOverlay.onclick = closeSideMenu;

document.addEventListener("keydown", event => {
  if (!sideMenu.classList.contains("open")) {
    return;
  }

  if (event.key === "Escape") {
    closeSideMenu();
    return;
  }

  if (event.key !== "Tab") {
    return;
  }

  const items = sideMenu.querySelectorAll(
    "button:not(:disabled), a[href]"
  );

  const first = items[0];
  const last = items[items.length - 1];

  if (
    event.shiftKey &&
    document.activeElement === first
  ) {
    event.preventDefault();
    last.focus();
  } else if (
    !event.shiftKey &&
    document.activeElement === last
  ) {
    event.preventDefault();
    first.focus();
  }
});

// ------------------------------
// ナイトモード
// ------------------------------

function setNightMode(enabled) {
  document.body.classList.toggle(
    "nightMode",
    enabled
  );

  nightModeBtn.classList.toggle("active", enabled);

  nightModeBtn.setAttribute(
    "aria-pressed",
    String(enabled)
  );

  nightModeStatus.textContent =
    enabled ? "オン" : "オフ";

  if (!recording) {
    stopWaveform();
  }
}

nightModeBtn.onclick = () => {
  const enabled =
    !document.body.classList.contains("nightMode");

  setNightMode(enabled);

  try {
    localStorage.setItem(
      "nightMode",
      enabled ? "on" : "off"
    );
  } catch (error) {
    console.error(error);
  }
};

// ------------------------------
// 本のプレビュー
// ------------------------------

function buildBookPages() {
  const pages = [];

  postsCache.slice().reverse().forEach(post => {
    const photos = (
      Array.isArray(post.photos) ? post.photos : []
    ).filter(photo => photo instanceof Blob);

    if (photos.length) {
      photos.forEach(photo => {
        pages.push({ post, photo });
      });
    } else if (
      (post.message || "").trim() ||
      post.audio
    ) {
      pages.push({ post, photo: null });
    }
  });

  return pages;
}

function resizeBookPreview() {
  if (!bookDialog.open) {
    return;
  }

  const availableWidth = Math.max(
    1,
    bookStage.clientWidth - BOOK_STAGE_PADDING * 2
  );

  const scale = Math.min(
    1,
    availableWidth / BOOK_WIDTH
  );

  bookObject.style.left =
    `${(bookStage.clientWidth - BOOK_WIDTH * scale) / 2}px`;

  bookObject.style.top =
    `${BOOK_STAGE_PADDING}px`;

  bookObject.style.transform =
    `scale(${scale})`;

  bookStage.style.height =
    `${(BOOK_HEIGHT + 20) * scale + BOOK_STAGE_PADDING * 2}px`;
}

$("bindBtn").onclick = () => {
  if (!db || !postsLoaded) {
    alert("記録の読み込みが完了してから開いてください");
    return;
  }

  if (recordingBusy || saving) {
    alert("録音・保存が完了してから開いてください");
    return;
  }

  closeSideMenu();

  bookPages = buildBookPages();
  currentSpread = -1;

  renderBookView();

  bookDialog.showModal();
  document.body.classList.add("bookOpen");

  resizeBookPreview();
};

$("closeBookBtn").onclick = () => {
  bookDialog.close();
};

bookDialog.addEventListener("click", event => {
  if (event.target !== bookDialog) {
    return;
  }

  const rect = bookDialog.getBoundingClientRect();

  if (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  ) {
    bookDialog.close();
  }
});

bookDialog.addEventListener("close", () => {
  document.body.classList.remove("bookOpen");
  clearBookSpread();
  menuBtn.focus();
});

$("prevSpreadBtn").onclick = () => {
  if (currentSpread >= 0) {
    currentSpread--;
    renderBookView();
  }
};

$("nextSpreadBtn").onclick = () => {
  if (
    currentSpread <
    Math.ceil(bookPages.length / 2) - 1
  ) {
    currentSpread++;
    renderBookView();
  }
};

// ------------------------------
// 本の音声
// ------------------------------

function clearBookAudio() {
  bookAudioPlayer.pause();
  bookAudioPlayer.removeAttribute("src");
  bookAudioPlayer.load();

  $("bookAudioArea").hidden = true;

  if (bookAudioURL) {
    URL.revokeObjectURL(bookAudioURL);
    bookAudioURL = null;
  }
}

function playBookAudio(post) {
  clearBookAudio();

  document.querySelectorAll("audio").forEach(audio => {
    if (audio !== bookAudioPlayer) {
      audio.pause();
    }
  });

  bookAudioURL =
    URL.createObjectURL(getAudioBlob(post));

  bookAudioPlayer.src = bookAudioURL;
  $("bookAudioArea").hidden = false;

  bookAudioPlayer.play().catch(() => {});
}

function clearBookSpread() {
  clearBookAudio();
  bookSpread.replaceChildren();

  bookURLs.forEach(url => {
    URL.revokeObjectURL(url);
  });

  bookURLs = [];
}

function createVoiceBlock(post) {
  const block = createElement("div", "pageVoice");
  const qrBox = createElement("div", "pageQR");

  const button = createElement(
    "button", "listenBtn", "▶ 音声を聴く"
  );

  button.type = "button";
  button.onclick = () => playBookAudio(post);

  block.append(qrBox, button);

  if (
    location.protocol !== "https:" &&
    location.protocol !== "http:"
  ) {
    qrBox.classList.add("qrUnavailable");
    qrBox.textContent = "Web上でQRを表示";
    return block;
  }

  if (typeof QRCode === "undefined") {
    qrBox.classList.add("qrUnavailable");
    qrBox.textContent = "QR読込エラー";
    return block;
  }

  try {
    const url = new URL(location.href);

    url.search = "";
    url.hash = `audio-${post.id}`;

    new QRCode(qrBox, {
      text: url.href,
      width: 128,
      height: 128,
      colorDark: "#20292e",
      colorLight: "#ffffff",
      correctLevel: QRCode.CorrectLevel.M
    });

    qrBox.removeAttribute("title");
    qrBox.setAttribute("role", "img");

    qrBox.setAttribute(
      "aria-label",
      "保存した音声を開くQRコード"
    );
  } catch (error) {
    console.error(error);

    qrBox.replaceChildren();
    qrBox.classList.add("qrUnavailable");
    qrBox.textContent = "QR生成エラー";
  }

  return block;
}

// ------------------------------
// 本の表紙
// ------------------------------

function createBookFrontCover() {
  const cover = createElement(
    "article", "bookFrontCover"
  );

  cover.setAttribute(
    "aria-label",
    "3IND、バインドの表紙"
  );

  const binding = createElement(
    "div", "coverBinding"
  );

  binding.setAttribute("aria-hidden", "true");

  for (let i = 0; i < 3; i++) {
    binding.appendChild(createElement("span"));
  }

  const top = createElement("div", "coverTop");

  top.appendChild(
    createElement("span", "", "VOL. 01")
  );

  const center = createElement("div", "coverCenter");

  center.append(
    createElement("p", "coverKana", "バインド"),
    createElement("h3", "coverLogo", "3IND")
  );

  const bottom = createElement("div", "coverBottom");

  if (postsCache.length) {
    const start = getBookDate(
      postsCache[postsCache.length - 1]
    );

    const end = getBookDate(postsCache[0]);

    bottom.appendChild(
      createElement(
        "p",
        "coverDate",
        start === end
          ? start
          : `${start} — ${end}`
      )
    );
  }

  bottom.appendChild(
    createElement(
      "p", "coverEdition", "日々を、一冊に。"
    )
  );

  cover.append(binding, top, center, bottom);

  return cover;
}

// ------------------------------
// 本文ページ
// ------------------------------

function createBookPage(entry, index, side) {
  const page = createElement(
    "article", `bookPage ${side}`
  );

  if (!entry) {
    page.classList.add("blankPage");
    page.setAttribute("aria-label", "空白のページ");
    return page;
  }

  const post = entry.post;

  page.setAttribute(
    "aria-label",
    `${index + 1}ページ、${getBookDate(post)}`
  );

  const head = createElement(
    "div", "pageRunningHead"
  );

  head.appendChild(
    createElement("span", "", getBookDate(post))
  );

  page.appendChild(head);

  const content = createElement(
    "div", "pageContent"
  );

  content.classList.toggle(
    "withoutPhoto",
    !entry.photo
  );

  content.classList.toggle(
    "withoutVoice",
    !post.audio
  );

  const photoArea = createElement(
    "div", "pagePhotoArea"
  );

  if (entry.photo) {
    const image = createElement("img", "pagePhoto");
    const url = URL.createObjectURL(entry.photo);

    bookURLs.push(url);

    image.src = url;
    image.alt = post.message || "保存した写真";

    photoArea.appendChild(image);
  }

  const caption = createElement(
    "div", "pageCaptionArea"
  );

  const message = (post.message || "").trim();

  if (message) {
    caption.appendChild(
      createElement("p", "captionText", message)
    );

    // 長い文章もキーボードでスクロール可能にする
    caption.tabIndex = 0;
    caption.setAttribute("aria-label", "本文");
  } else {
    content.classList.add("withoutMessage");
  }

  const voice = createElement(
    "div", "pageVoiceArea"
  );

  if (post.audio) {
    voice.appendChild(createVoiceBlock(post));
  }

  content.append(photoArea, caption, voice);
  page.appendChild(content);

  const footer = createElement("div", "pageFooter");

  footer.appendChild(
    createElement(
      "span",
      "",
      String(index + 1).padStart(3, "0")
    )
  );

  page.appendChild(footer);

  return page;
}

function renderBookView() {
  clearBookSpread();

  const isCover = currentSpread === -1;
  const total = bookPages.length;

  bookObject.classList.toggle("isCover", isCover);

  if (isCover) {
    bookSpread.appendChild(createBookFrontCover());

    $("spreadIndicator").textContent = "COVER";

    $("bookStatus").textContent = total
      ? "表紙を開いて、最初の思い出から。"
      : "記録を保存すると、本の中にページが増えていきます。";
  } else {
    const start = currentSpread * 2;

    bookSpread.append(
      createBookPage(
        bookPages[start] || null,
        start,
        "leftPage"
      ),
      createBookPage(
        bookPages[start + 1] || null,
        start + 1,
        "rightPage"
      )
    );

    $("spreadIndicator").textContent =
      `${start + 1}–${Math.min(start + 2, total)} / ${total}`;

    $("bookStatus").textContent =
      "写真と、言葉と、その日の声。";
  }

  $("prevSpreadBtn").disabled = isCover;

  $("prevSpreadBtn").textContent =
    currentSpread === 0 ? "← 表紙へ" : "← 前へ";

  $("nextSpreadBtn").disabled =
    !total ||
    currentSpread >= Math.ceil(total / 2) - 1;

  $("nextSpreadBtn").textContent =
    isCover ? "開く →" : "次へ →";

  resizeBookPreview();
}

// ------------------------------
// QRリンク
// ------------------------------

function handleAudioHash() {
  const match = location.hash.match(/^#audio-(\d+)$/);
  const status = $("routeStatus");

  if (!match) {
    status.hidden = true;
    return;
  }

  if (!postsLoaded) {
    return;
  }

  const post = postsCache.find(
    item => String(item.id) === match[1]
  );

  status.hidden = false;

  if (!post || !post.audio) {
    status.textContent =
      "このブラウザには該当する音声がありません。記録を保存した端末・ブラウザで開いてください。";
    return;
  }

  status.textContent =
    "音声のある思い出を開きました。再生ボタンを押して聴いてください。";

  const date = getPostDate(post);

  if (
    !Number.isNaN(date.getTime()) &&
    (
      Number(timelineYear.value) !== date.getFullYear() ||
      Number(timelineMonth.value) !== date.getMonth() + 1
    )
  ) {
    selectTimelineDate(date);
    renderTimeline();
  }

  timeline.querySelectorAll(".highlightMemory")
    .forEach(item => {
      item.classList.remove("highlightMemory");
    });

  const card = $(`memory-${post.id}`);

  if (card) {
    card.classList.add("highlightMemory");

    requestAnimationFrame(() => {
      const reduceMotion = window.matchMedia(
        "(prefers-reduced-motion: reduce)"
      ).matches;

      card.scrollIntoView({
        behavior: reduceMotion ? "auto" : "smooth",
        block: "center"
      });
    });
  }
}

window.addEventListener("hashchange", handleAudioHash);

// ------------------------------
// カバー写真
// 既存の背景用データベースを維持
// ------------------------------

const backgroundDialog = $("backgroundDialog");
const cropCanvas = $("cropCanvas");
const cropViewport = $("cropViewport");
const cropContext = cropCanvas.getContext("2d");

let backgroundDB = null;
let savedBackground = null;
let bannerURL = null;

let cropImage = null;
let cropSource = null;
let cropImageURL = null;

let cropState = {
  zoom: 1,
  x: 0.5,
  y: 0.5
};

let backgroundBusy = false;
let backgroundLoading = false;
let backgroundGeneration = 0;

let drag = null;
let backgroundReturnFocus = null;

const backgroundReady = new Promise(resolve => {
  let request;

  try {
    request = indexedDB.open("BindAppearanceDB", 1);
  } catch (error) {
    console.error(error);
    resolve(false);
    return;
  }

  request.onupgradeneeded = () => {
    if (
      !request.result.objectStoreNames.contains("settings")
    ) {
      request.result.createObjectStore("settings");
    }
  };

  request.onerror = () => resolve(false);

  request.onblocked = () => {
    $("backgroundStatus").textContent =
      "別のタブを閉じて、もう一度開いてください。";
  };

  request.onsuccess = () => {
    backgroundDB = request.result;

    backgroundDB.onversionchange = () => {
      backgroundDB.close();
      backgroundDB = null;
      updateBackgroundControls();
    };

    const read = backgroundDB
      .transaction("settings", "readonly")
      .objectStore("settings")
      .get("banner");

    read.onsuccess = () => {
      savedBackground = read.result || null;
      applyBanner();
      resolve(true);
    };

    read.onerror = () => resolve(false);
  };
});

function applyBanner() {
  if (bannerURL) {
    URL.revokeObjectURL(bannerURL);
    bannerURL = null;
  }

  if (savedBackground?.preview instanceof Blob) {
    bannerURL =
      URL.createObjectURL(savedBackground.preview);

    $("bannerImage").src = bannerURL;
    $("bannerBtn").hidden = false;
  } else {
    $("bannerBtn").hidden = true;
    $("bannerImage").removeAttribute("src");
  }
}

function updateBackgroundControls() {
  $("cropControls").disabled =
    !cropImage || backgroundBusy || backgroundLoading;

  $("saveBackgroundBtn").disabled =
    !cropImage ||
    !backgroundDB ||
    backgroundBusy ||
    backgroundLoading;

  $("removeBackgroundBtn").disabled =
    !savedBackground ||
    !backgroundDB ||
    backgroundBusy ||
    backgroundLoading;

  $("backgroundInput").disabled =
    backgroundBusy || backgroundLoading;

  $("closeBackgroundBtn").disabled = backgroundBusy;
  $("cancelBackgroundBtn").disabled = backgroundBusy;
}

function syncCropControls() {
  $("cropZoom").value = String(cropState.zoom);
  $("cropX").value = String(cropState.x * 100);
  $("cropY").value = String(cropState.y * 100);

  $("cropZoomValue").textContent =
    `${Math.round(cropState.zoom * 100)}%`;
}

function cropGeometry() {
  const scale = Math.max(
    cropCanvas.width / cropImage.naturalWidth,
    cropCanvas.height / cropImage.naturalHeight
  ) * cropState.zoom;

  const width = cropImage.naturalWidth * scale;
  const height = cropImage.naturalHeight * scale;

  return {
    width,
    height,
    overflowX: Math.max(0, width - cropCanvas.width),
    overflowY: Math.max(0, height - cropCanvas.height)
  };
}

function drawCrop() {
  cropContext.clearRect(
    0, 0, cropCanvas.width, cropCanvas.height
  );

  $("cropPlaceholder").hidden = !!cropImage;

  cropViewport.classList.toggle(
    "hasImage",
    !!cropImage
  );

  if (!cropImage) {
    return;
  }

  const geometry = cropGeometry();

  cropContext.imageSmoothingEnabled = true;
  cropContext.imageSmoothingQuality = "high";

  cropContext.drawImage(
    cropImage,
    -geometry.overflowX * cropState.x,
    -geometry.overflowY * cropState.y,
    geometry.width,
    geometry.height
  );
}

function decodePhoto(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();

    image.onload = () => resolve({ image, url });

    image.onerror = () => {
      URL.revokeObjectURL(url);

      reject(
        new Error(
          "画像を読み込めません。JPEG・PNGなどの写真を選んでください。"
        )
      );
    };

    image.src = url;
  });
}

function canvasBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error("画像を作成できませんでした。"));
      }
    }, "image/jpeg", 0.92);
  });
}

function clearCrop() {
  cropImage = null;
  cropSource = null;

  if (cropImageURL) {
    URL.revokeObjectURL(cropImageURL);
    cropImageURL = null;
  }

  drag = null;
  cropViewport.classList.remove("dragging");
}

async function setCropPhoto(
  blob,
  state,
  token,
  normalize
) {
  let decoded = await decodePhoto(blob);

  try {
    if (normalize) {
      const canvas = document.createElement("canvas");

      const scale = Math.min(
        1,
        4096 / Math.max(
          decoded.image.naturalWidth,
          decoded.image.naturalHeight
        )
      );

      canvas.width = Math.max(
        1,
        Math.round(decoded.image.naturalWidth * scale)
      );

      canvas.height = Math.max(
        1,
        Math.round(decoded.image.naturalHeight * scale)
      );

      const context = canvas.getContext("2d");

      context.fillStyle = "#ffffff";
      context.fillRect(
        0, 0, canvas.width, canvas.height
      );

      context.drawImage(
        decoded.image,
        0, 0,
        canvas.width,
        canvas.height
      );

      blob = await canvasBlob(canvas);

      URL.revokeObjectURL(decoded.url);
      decoded = await decodePhoto(blob);
    }

    if (
      token !== backgroundGeneration ||
      !backgroundDialog.open
    ) {
      URL.revokeObjectURL(decoded.url);
      return;
    }

    clearCrop();

    cropImage = decoded.image;
    cropImageURL = decoded.url;
    cropSource = blob;

    const x = Number(state.x);
    const y = Number(state.y);

    cropState = {
      zoom: Math.max(
        1,
        Math.min(3, Number(state.zoom) || 1)
      ),
      x: Number.isFinite(x)
        ? Math.max(0, Math.min(1, x))
        : 0.5,
      y: Number.isFinite(y)
        ? Math.max(0, Math.min(1, y))
        : 0.5
    };

    syncCropControls();
    drawCrop();
  } catch (error) {
    URL.revokeObjectURL(decoded.url);
    throw error;
  }
}

// ------------------------------
// 背景設定を開く・閉じる
// ------------------------------

async function openBackgroundSettings(
  fromBanner = false
) {
  backgroundReturnFocus = fromBanner
    ? $("bannerBtn")
    : menuBtn;

  closeSideMenu();
  clearCrop();

  cropState = { zoom: 1, x: 0.5, y: 0.5 };

  matchCropRatio();
  syncCropControls();
  drawCrop();

  backgroundLoading = true;

  $("backgroundStatus").textContent = "読み込み中...";
  updateBackgroundControls();

  backgroundDialog.showModal();
  document.body.classList.add("backgroundOpen");

  const token = ++backgroundGeneration;

  try {
    const ready = await backgroundReady;

    if (token !== backgroundGeneration) {
      return;
    }

    if (!ready || !backgroundDB) {
      throw new Error(
        "背景設定を読み込めません。ページを再読み込みしてください。"
      );
    }

    if (savedBackground?.source) {
      await setCropPhoto(
        savedBackground.source,
        savedBackground.crop || {
          zoom: 1,
          x: 0.5,
          y: 0.5
        },
        token,
        false
      );
    }

    if (token === backgroundGeneration) {
      $("backgroundStatus").textContent = "";
    }
  } catch (error) {
    if (token === backgroundGeneration) {
      $("backgroundStatus").textContent = error.message;
    }
  } finally {
    if (token === backgroundGeneration) {
      backgroundLoading = false;
      updateBackgroundControls();
    }
  }
}

$("backgroundSettingsBtn").onclick = () => {
  openBackgroundSettings();
};

$("bannerBtn").onclick = () => {
  openBackgroundSettings(true);
};

function closeBackgroundSettings() {
  if (!backgroundBusy) {
    backgroundDialog.close();
  }
}

$("closeBackgroundBtn").onclick =
  closeBackgroundSettings;

$("cancelBackgroundBtn").onclick =
  closeBackgroundSettings;

backgroundDialog.addEventListener("cancel", event => {
  if (backgroundBusy) {
    event.preventDefault();
  }
});

backgroundDialog.addEventListener("close", () => {
  backgroundGeneration++;
  backgroundLoading = false;

  clearCrop();
  $("backgroundInput").value = "";

  document.body.classList.remove("backgroundOpen");

  const focusTarget =
    backgroundReturnFocus && !backgroundReturnFocus.hidden
      ? backgroundReturnFocus
      : menuBtn;

  focusTarget.focus();
});

// ------------------------------
// 背景写真の選択
// ------------------------------

$("backgroundInput").addEventListener(
  "change",
  async () => {
    const file = $("backgroundInput").files[0];

    $("backgroundInput").value = "";

    if (!file) {
      return;
    }

    if (file.size > 20 * 1024 * 1024) {
      $("backgroundStatus").textContent =
        "20MB以下の写真を選んでください。";
      return;
    }

    if (
      file.type &&
      !file.type.startsWith("image/")
    ) {
      $("backgroundStatus").textContent =
        "画像ファイルを選んでください。";
      return;
    }

    const token = ++backgroundGeneration;

    backgroundLoading = true;
    updateBackgroundControls();

    $("backgroundStatus").textContent =
      "写真を読み込み中...";

    try {
      await setCropPhoto(
        file,
        { zoom: 1, x: 0.5, y: 0.5 },
        token,
        true
      );

      if (token === backgroundGeneration) {
        $("backgroundStatus").textContent =
          "位置を調整して「保存する」を押してください。";
      }
    } catch (error) {
      if (token === backgroundGeneration) {
        $("backgroundStatus").textContent =
          error.message;
      }
    } finally {
      if (token === backgroundGeneration) {
        backgroundLoading = false;
        updateBackgroundControls();
      }
    }
  }
);

// ------------------------------
// スライダーで調整
// ------------------------------

["cropZoom", "cropX", "cropY"].forEach(id => {
  $(id).addEventListener("input", () => {
    cropState = {
      zoom: Number($("cropZoom").value),
      x: Number($("cropX").value) / 100,
      y: Number($("cropY").value) / 100
    };

    syncCropControls();
    drawCrop();
  });
});

$("resetCropBtn").onclick = () => {
  cropState = { zoom: 1, x: 0.5, y: 0.5 };

  syncCropControls();
  drawCrop();
};

// ------------------------------
// ドラッグで位置調整
// ------------------------------

cropViewport.addEventListener("pointerdown", event => {
  if (
    !cropImage ||
    backgroundBusy ||
    backgroundLoading ||
    drag ||
    event.button !== 0
  ) {
    return;
  }

  const geometry = cropGeometry();
  const rect = cropViewport.getBoundingClientRect();

  drag = {
    id: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    startX: cropState.x,
    startY: cropState.y,
    geometry,
    ratio: cropCanvas.width / rect.width
  };

  cropViewport.setPointerCapture(event.pointerId);
  cropViewport.classList.add("dragging");

  event.preventDefault();
});

cropViewport.addEventListener("pointermove", event => {
  if (!drag || event.pointerId !== drag.id) {
    return;
  }

  if (drag.geometry.overflowX > 0) {
    cropState.x = Math.max(
      0,
      Math.min(
        1,
        drag.startX -
          (event.clientX - drag.x) *
          drag.ratio /
          drag.geometry.overflowX
      )
    );
  }

  if (drag.geometry.overflowY > 0) {
    cropState.y = Math.max(
      0,
      Math.min(
        1,
        drag.startY -
          (event.clientY - drag.y) *
          drag.ratio /
          drag.geometry.overflowY
      )
    );
  }

  syncCropControls();
  drawCrop();
});

[
  "pointerup",
  "pointercancel",
  "lostpointercapture"
].forEach(type => {
  cropViewport.addEventListener(type, event => {
    if (drag?.id === event.pointerId) {
      drag = null;
      cropViewport.classList.remove("dragging");
    }
  });
});

// ------------------------------
// 背景写真の保存・削除
// ------------------------------

function writeBackground(value) {
  return new Promise((resolve, reject) => {
    const tx =
      backgroundDB.transaction("settings", "readwrite");

    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);

    tx.onabort = () => {
      reject(tx.error || new Error("保存失敗"));
    };

    if (value) {
      tx.objectStore("settings").put(value, "banner");
    } else {
      tx.objectStore("settings").delete("banner");
    }
  });
}

$("saveBackgroundBtn").onclick = async () => {
  if (
    !cropImage ||
    !backgroundDB ||
    backgroundBusy ||
    backgroundLoading
  ) {
    return;
  }

  backgroundBusy = true;
  updateBackgroundControls();

  $("backgroundStatus").textContent = "保存中...";

  try {
    const value = {
      source: cropSource,
      crop: { ...cropState },
      preview: await canvasBlob(cropCanvas)
    };

    await writeBackground(value);

    savedBackground = value;

    applyBanner();
    backgroundDialog.close();
  } catch (error) {
    console.error(error);

    $("backgroundStatus").textContent =
      "保存できませんでした。空き容量を確認して、もう一度お試しください。";
  } finally {
    backgroundBusy = false;
    updateBackgroundControls();
  }
};

$("removeBackgroundBtn").onclick = async () => {
  if (
    !savedBackground ||
    !backgroundDB ||
    backgroundBusy ||
    backgroundLoading
  ) {
    return;
  }

  backgroundBusy = true;
  updateBackgroundControls();

  $("backgroundStatus").textContent = "変更中...";

  try {
    await writeBackground(null);

    savedBackground = null;

    applyBanner();
    backgroundDialog.close();
  } catch (error) {
    console.error(error);

    $("backgroundStatus").textContent =
      "変更できませんでした。もう一度お試しください。";
  } finally {
    backgroundBusy = false;
    updateBackgroundControls();
  }
};

// ------------------------------
// 写真に合わせた背景色
// ------------------------------

const hero = $("brandHero");
const banner = $("bannerBtn");
const bannerImage = $("bannerImage");
const themeMeta = document.querySelector(
  'meta[name="theme-color"]'
);

let photoColor = null;
let logoBrightness = 150;
let analyzedSource = "";

const themeVariables = [
  "--bg",
  "--surface",
  "--soft",
  "--line"
];

function blend(base, color, amount) {
  const result = base.map((value, index) => {
    return Math.round(
      value * (1 - amount) +
      color[index] * amount
    );
  });

  return `rgb(${result.join(", ")})`;
}

function applyPhotoTheme() {
  const hasPhoto =
    !banner.hidden &&
    !!bannerImage.getAttribute("src");

  hero.classList.toggle("hasBanner", hasPhoto);

  const night =
    document.body.classList.contains("nightMode");

  if (!hasPhoto || !photoColor) {
    themeVariables.forEach(name => {
      document.body.style.removeProperty(name);
    });

    hero.style.removeProperty("--banner-ink");
    hero.style.removeProperty("--banner-shadow");

    if (themeMeta) {
      themeMeta.content =
        night ? "#152129" : "#f4f8fa";
    }

    return;
  }

  let background;

  if (night) {
    background = blend(
      [21, 33, 41],
      photoColor,
      0.12
    );

    document.body.style.setProperty(
      "--bg",
      background
    );

    document.body.style.setProperty(
      "--surface",
      blend([29, 46, 56], photoColor, 0.08)
    );

    document.body.style.setProperty(
      "--soft",
      blend([37, 60, 73], photoColor, 0.12)
    );

    document.body.style.setProperty(
      "--line",
      blend([62, 88, 103], photoColor, 0.16)
    );
  } else {
    background = blend(
      [244, 248, 250],
      photoColor,
      0.18
    );

    document.body.style.setProperty(
      "--bg",
      background
    );

    document.body.style.setProperty(
      "--surface",
      blend([255, 255, 255], photoColor, 0.035)
    );

    document.body.style.setProperty(
      "--soft",
      blend([234, 244, 248], photoColor, 0.12)
    );

    document.body.style.setProperty(
      "--line",
      blend([213, 228, 235], photoColor, 0.16)
    );
  }

  const darkLogo = logoBrightness > 155;

  hero.style.setProperty(
    "--banner-ink",
    darkLogo ? "#20292e" : "#ffffff"
  );

  hero.style.setProperty(
    "--banner-shadow",
    darkLogo
      ? "0 1px 15px rgba(255,255,255,.65)"
      : "0 2px 18px rgba(0,0,0,.5)"
  );

  if (themeMeta) {
    themeMeta.content = background;
  }
}

function analyzePhoto() {
  const src = bannerImage.getAttribute("src");

  if (
    banner.hidden ||
    !src ||
    !bannerImage.complete ||
    !bannerImage.naturalWidth
  ) {
    return;
  }

  if (src === analyzedSource) {
    applyPhotoTheme();
    return;
  }

  try {
    const canvas = document.createElement("canvas");

    canvas.width = 32;
    canvas.height = 32;

    const context = canvas.getContext(
      "2d",
      { willReadFrequently: true }
    );

    context.drawImage(bannerImage, 0, 0, 32, 32);

    const pixels =
      context.getImageData(0, 0, 32, 32).data;

    let red = 0;
    let green = 0;
    let blue = 0;
    let weightTotal = 0;

    let logoLightTotal = 0;
    let logoPixelCount = 0;

    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        const index = (y * 32 + x) * 4;

        const r = pixels[index];
        const g = pixels[index + 1];
        const b = pixels[index + 2];
        const alpha = pixels[index + 3] / 255;

        if (alpha < 0.1) {
          continue;
        }

        const brightness =
          r * 0.299 + g * 0.587 + b * 0.114;

        const saturation =
          Math.max(r, g, b) - Math.min(r, g, b);

        let weight =
          alpha * (1 + saturation / 90);

        if (brightness > 240 || brightness < 18) {
          weight *= 0.25;
        }

        red += r * weight;
        green += g * weight;
        blue += b * weight;
        weightTotal += weight;

        // 左寄せのロゴが重なる範囲
        if (
          x >= 3 && x <= 16 &&
          y >= 5 && y <= 25
        ) {
          logoLightTotal += brightness;
          logoPixelCount++;
        }
      }
    }

    if (weightTotal > 0) {
      photoColor = [
        Math.round(red / weightTotal),
        Math.round(green / weightTotal),
        Math.round(blue / weightTotal)
      ];
    }

    logoBrightness = logoPixelCount
      ? logoLightTotal / logoPixelCount
      : 150;

    analyzedSource = src;
    applyPhotoTheme();
  } catch (error) {
    console.error(error);

    photoColor = null;
    applyPhotoTheme();
  }
}

bannerImage.addEventListener("load", analyzePhoto);

const imageObserver = new MutationObserver(() => {
  const src = bannerImage.getAttribute("src");

  if (!src || banner.hidden) {
    photoColor = null;
    analyzedSource = "";
    applyPhotoTheme();
    return;
  }

  if (src !== analyzedSource) {
    photoColor = null;
  }

  applyPhotoTheme();
  analyzePhoto();
});

imageObserver.observe(bannerImage, {
  attributes: true,
  attributeFilter: ["src"]
});

imageObserver.observe(banner, {
  attributes: true,
  attributeFilter: ["hidden"]
});

const nightObserver = new MutationObserver(() => {
  applyPhotoTheme();
});

nightObserver.observe(document.body, {
  attributes: true,
  attributeFilter: ["class"]
});

// ------------------------------
// 切り取り画面の比率
// ------------------------------

function matchCropRatio() {
  const rect = $("brandHeaderForCrop")
    ? $("brandHeaderForCrop").getBoundingClientRect()
    : document.querySelector(".brandHeader")
      .getBoundingClientRect();

  if (!rect.width || !rect.height) {
    return;
  }

  const width = 1500;
  const height = Math.max(
    1,
    Math.round(width * rect.height / rect.width)
  );

  cropViewport.style.aspectRatio =
    `${rect.width} / ${rect.height}`;

  if (
    cropCanvas.width !== width ||
    cropCanvas.height !== height
  ) {
    cropCanvas.width = width;
    cropCanvas.height = height;
    drawCrop();
  }
}

// ------------------------------
// 初期化
// ------------------------------

let savedNightMode = "off";

try {
  savedNightMode = localStorage.getItem("nightMode");
} catch (error) {
  console.error(error);
}

setNightMode(savedNightMode === "on");

updateMessageCount();
updateControls();
openDB();

matchCropRatio();
applyPhotoTheme();
analyzePhoto();

window.addEventListener("resize", () => {
  if (!recording) {
    stopWaveform();
  }

  resizeBookPreview();
  matchCropRatio();
});

if ("ResizeObserver" in window) {
  const bookObserver =
    new ResizeObserver(resizeBookPreview);

  bookObserver.observe(bookDialog);

  const heroObserver =
    new ResizeObserver(matchCropRatio);

  heroObserver.observe(
    document.querySelector(".brandHeader")
  );
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden && recording) {
    stopRecording();
  }
});
// 저장 전, 선택한 사진을 「写真を撮る」 버튼 안에 미리 표시
;(() => {
  const input = document.getElementById("photoInput");
  const button = document.getElementById("openPhotoBtn");

  // 기존 카메라 아이콘은 유지하고 버튼 글자만 바꿀 수 있게 분리
  const label = document.createElement("span");
  const originalText = Array.from(button.childNodes).find(
    node => node.nodeType === Node.TEXT_NODE && node.textContent.trim()
  );

  label.textContent = "写真を撮る";
  if (originalText) {
    originalText.replaceWith(label);
  } else {
    button.append(label);
  }

  let currentFile = null;
  let previewURL = "";
  let thumbnail = null;

  function updatePhotoPreview() {
    const file = input.files[0] || null;
    if (file === currentFile) return;
    currentFile = file;

    if (thumbnail) thumbnail.remove();
    if (previewURL) URL.revokeObjectURL(previewURL);

    thumbnail = null;
    previewURL = "";
    button.classList.remove("hasPhotoPreview");
    label.textContent = file ? "写真を変更" : "写真を撮る";

    if (!file) return;

    const image = new Image();
    image.className = "draftPhotoThumb";
    image.alt = "";
    thumbnail = image;

    // 사진을 다 읽은 뒤 아이콘과 교체해서 빈 칸이 보이지 않게 함
    image.onload = () => {
      if (thumbnail !== image) return;
      button.prepend(image);
      button.classList.add("hasPhotoPreview");
    };

    previewURL = URL.createObjectURL(file);
    image.src = previewURL;
  }

  // 카메라 촬영과 앨범 선택 모두 기존 photoInput을 거쳐 들어옴
  input.addEventListener("change", updatePhotoPreview);

  // 기존 저장 처리가 입력값을 비우고 버튼을 다시 활성화할 때 초기화
  new MutationObserver(updatePhotoPreview).observe(input, {
    attributes: true,
    attributeFilter: ["disabled"]
  });

  updatePhotoPreview();
})();