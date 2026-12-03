/**
 * pages/capture/capture.js — 采集页（第1期：文字/照片/语音/原声/视频 全部已接后端形状）
 * 依据 v2.4 §四：老人按住说话 / 打字 / 传照片 / 传视频 / 留个声
 * 交互铁律（sandy 拍板）：合格线 =「摁一下，哒哒就说」——
 *   照微信「按住说话」，不发明新交互，老人学不会＝不合格。
 *
 * 权限可见性口径（小鲸鱼 09-26 单《权限可见性口径+采集页对齐》，permissions.py 20/20 实测）：
 *   - 首页显示几篇由后端按关系算；前端**不给任何权限勾选框**（v2.4 铁律）
 *   - 能看就能添 → 能进本页即视为有添素材权限
 *
 * 接口路径（小鲸鱼 09-26 纠偏单 + 09-28《接口定义_采集v1.1》，全部冻结）：
 *   - 文字   POST /api/echoes/clip/text
 *   - 照片/语音/原声/视频
 *            POST /api/echoes/storage/upload_url  （必须带 actor_id + kind → 拿 key + 上传地址）
 *            wx.uploadFile 上传（后端 upload_form，POST 表单，字段名 file，key 在 URL）
 *            POST /api/echoes/storage/confirm     （登记入库；返回 media_url，**不再重复挂 clip**）
 *   - 补转写 POST /api/echoes/clip/transcribe  （幂等）
 *   - 取筐   GET  /api/echoes/clip/list?story_id=&viewer_id=&owner_id=（owner_id 必带）
 *   2026-10-24 改（依据小鲸鱼真机回归单 + 后端 ebe9e0a）：旧流程用 /upload/url（缺 actor_id 被拒）
 *   且上传后没登记，真机上表现为「传了半天失败/传上去没登记」。以上为现行唯一流程。
 *
 * 信封 {ok,data,error,code}；**前端只看 ok**，ok=false 时把 error（中文人话）原样显示。
 * 三个铁律（v2.4 §六）：
 *   1) keep_original_voice 恒 true → 前端**不传**该字段（传了后端强制改回）
 *   2) transcribe_failed 不算失败 → 原声已存，用灰/黄提示，**不弹红叉、不提示重录**
 *   3) audio_path 是本机路径 → 前端**不传**
 */
const app = getApp();
const api = require('../../utils/api.js');

// 3 个入口（★ 11-10 sandy 真机实测定死：5 个太多，且「说话」和「留个声」他分不清）
//   ①说话（语音→转文字，原声一并留着）②照片视频（一个框，图库两边都能选）③打字
// 注意：后端 clip_type 仍是 voice/audio/original/image/video/text 六种，这里只改前端入口，不改数据形状
const TYPES = ['voice', 'media', 'text'];   // ★ 11-10 sandy 定：5 入口收成 3 个（说话 / 照片视频 / 打字）

// 校验上限（与小鲸鱼《接口定义_采集v1.1》第四节一致，本地先拦少跑一趟网络）
const MAX_AUDIO_MB = 20;
const MAX_VIDEO_MB = 200;
const MIN_AUDIO_SEC = 0.5;
// ★ 2026-11-27：一次按住的硬上限（15 分钟）。写在常量里，start 和秒数计时共用同一个数，
//   免得两边各写一份、上限到了却没人把"还在录"的状态收回。
const MAX_REC_MS = 15 * 60 * 1000;

/** 统一请求：只看 ok，error 直显；code 留给调用方分支（实现在 utils/api.js） */
const callApi = api.request;

Page({
  data: {
    uiMode: 'standard',
    type: 'voice',
    storyId: null,
    // user_id = 微信 openid（小鲸鱼《接口定义_登录态v1_20260929》），由 app.ensureLogin() 落定；
    // 不再写死假 id。取不到时为空串，操作前会提示先登录。
    actorId: '',
    text: '',
    recording: false,
    recSec: 0,
    recSecText: '00:00',
    mediaList: [],     // 本地已选/已录素材（仅展示用）
    clips: [],         // 后端素材筐（已排序，直接渲染）
    ownerId: '',       // 书的主人（权限判定的根）；空＝用 actorId 顶上（自述场景）
    notice: '',        // 上一次操作的软提示（灰/黄，不吓人）
    // ★ 2026-10-31 三链路：刚才那段说了什么（大字回显）+ 交给采访页的上一句
    lastTranscript: '',
    last_answer: ''
  },

  /** 隐私同意后：老人可能就是从「同意」直接按下去说的，这里不做任何阻塞 */
  onPrivacyAgree() {},

  onLoad(query) {
    // ★ 2026-11-26：采集页是真正调录音的地方。从分享/扫码直接落进来的老人，
    //   没走首页 → 也必须在这里查一次隐私授权，否则按住说完全是白按。
    const pg0 = this.selectComponent('#pg');
    if (pg0 && pg0.check) pg0.check();
    const type = TYPES.indexOf(query.type) >= 0 ? query.type : 'voice';
    const g = app.globalData;
    this.setData({
      uiMode: app.getUiMode(),
      type,
      storyId: query.storyId || g.currentStoryId || null,
      actorId: g.userId || '',
      ownerId: query.ownerId || g.ownerId || ''   // 书主人；缺省空＝用 actorId 顶上（自述场景）
    });
    // 登录可能还在路上（onLaunch 异步）—— 落定后补上，不打断用户
    if (!this.data.actorId) {
      app.ensureLogin().then(() => {
        const uid = app.globalData.userId || '';
        if (uid) this.setData({ actorId: uid });
        this.ensureStory().then(() => {
          if (this.data.storyId) this.refreshClips();
          this.drainPendingUploads();
        });
      });
    } else {
      // ★ 登录已就绪：立刻保证有一个筐，并取回里面的素材
      this.ensureStory().then(() => {
        if (this.data.storyId) this.refreshClips();
        this.drainPendingUploads();
      });
    }
    if (this.data.storyId) this.refreshClips();
    // ★ 12-03：上次没按保存就退出/被打断的那段字，重进来原样带回来（打字的防丢网）
    this._loadDraft();
  },

  /**
   * 统一登录守卫：只给「必须有 user_id 才可能成功」的动作用（文字提交/刷新等）。
   * ★ 录音不用它 —— 录音必须乐观放行，见 onHoldStart（2026-10-31 P0）。
   */
  requireLogin() {
    if (this.data.actorId) return true;
    const uid = (app.globalData && app.globalData.userId) || '';
    if (uid) { this.setData({ actorId: uid }); return true; }
    // 2026-10-27：区分「还在登录」和「登录已失败」，失败时把真实原因说出来并给重试入口
    if (app.globalData.loginError) {
      this.showLoginFailed(app.globalData.loginError);
      return false;
    }
    // 2026-10-31：不再说「正在准备，稍等一下再试」这种没信息量的话
    const pending = app.globalData.loginPending || app.globalData.loginReady === false;
    wx.showToast({ title: pending ? '正在登录，1 秒后自动重试' : '还没登录好，点一下重试', icon: 'none' });
    app.ensureLogin().then(() => {
      if (app.globalData.userId) this.setData({ actorId: app.globalData.userId });
      else if (app.globalData.loginError) this.showLoginFailed(app.globalData.loginError);
    });
    return false;
  },

  /**
   * ★ 2026-10-31 P0：录音乐观放行
   * 老人摁一下就该有声音，不能被登录态挡在门外。
   * 有 userId → 照常立刻上传；没有 → 先存本地 pendingUpload，登录就绪后统一补传。
   */
  _stashPending(tempFilePath) {
    try {
      const key = 'pendingUploads';
      const list = wx.getStorageSync(key) || [];
      list.push({
        path: tempFilePath, type: this.data.type, storyId: this.data.storyId,
        duration: this._pendingDuration || 0, at: Date.now()
      });
      wx.setStorageSync(key, list.slice(-20));
    } catch (e) { /* 存储满了也不阻断录音本身 */ }
  },

  /** 登录就绪后补传本地暂存的录音（由 onShow / 登录回调触发） */
  drainPendingUploads() {
    const uid = (app.globalData && app.globalData.userId) || this.data.actorId || '';
    if (!uid) return;
    // 没有故事 → 先补一个（说明故事必填是「保存」的锅，不是录音的锅）
    if (!this.data.storyId) return;
    let list = [];
    try { list = wx.getStorageSync('pendingUploads') || []; } catch (e) { return; }
    if (!list.length) return;
    try { wx.setStorageSync('pendingUploads', []); } catch (e) {}
    list.forEach((item) => {
      if (!item || !item.path) return;
      // ★ 用「这条录音当时所在的故事」补传，不是用当前页面的故事（可能已经换了）
      const sid = item.storyId || this.data.storyId;
      if (sid) this.setData({ storyId: sid });
      wx.showToast({ title: '正在补传刚才那段', icon: 'none' });
      const name = (item.path.split('/').pop()) || 'voice.mp3';
      const dur = (item.duration || 0);
      this._uploadBytes(item.path, name, 0, 'audio/mpeg', item.type === 'original' ? 'original' : 'audio', dur)
        .then(() => this.refreshClips())
        .catch(() => { this._stashPending(item.path); });
    });
  },

  /** 登录失败的显式提示：给原因 + 一键重试（不再让用户点了没反应） */
  showLoginFailed(reason) {
    wx.showModal({
      title: '登录没成功',
      content: (reason || '网络不太好') + '\n\n点「重试」再来一次。',
      confirmText: '重试',
      cancelText: '先看看',
      success: (r) => {
        if (!r.confirm) return;
        app.globalData.loginError = '';
        app.globalData.userId = '';
        app.globalData.loginReady = false;
        wx.showLoading({ title: '正在登录' });
        app.ensureLogin().then(() => {
          wx.hideLoading();
          if (app.globalData.userId) {
            this.setData({ actorId: app.globalData.userId });
            wx.showToast({ title: '登录好了', icon: 'success' });
          } else {
            this.showLoginFailed(app.globalData.loginError || '还是没成功');
          }
        });
      }
    });
  },

  onTypeChange(e) {
    this.setData({ type: e.currentTarget.dataset.type, notice: '' });
  },

  /**
   * ★ 2026-10-31 P0 真凶：故事（素材筐）从没人建。
   * 采集页所有动作（录音/照片/文字）都挂在 story_id 上，而 story_id 只在
   * 首页点某条故事时才带过来；新用户首页列表是空的 → 永远没有 story_id
   * → 录音存不下、文字存不下、保存弹「还没有故事」。整条动线在第一步就断了。
   * 现在：进采集页就保证有一个筐 —— 有 storyId 直接用，没有就地建一条。
   */
  ensureStory() {
    if (this.data.storyId) return Promise.resolve(this.data.storyId);
    if (this._storyPending) return this._storyPending;
    const uid = this.data.actorId || (app.globalData && app.globalData.userId) || '';
    if (!uid) return Promise.resolve('');
    this._storyPending = api.storyCreate({ ownerId: uid, actorId: uid, title: '' })
      .then((d) => {
        const sid = (d && (d.story_id || (d.story && d.story.story_id))) || '';
        if (sid) {
          this.setData({ storyId: sid });
          app.globalData.currentStoryId = sid;
        }
        this._storyPending = null;
        return sid;
      })
      .catch(() => { this._storyPending = null; return ''; });
    return this._storyPending;
  },

  /** 素材类型的中文名（原来直接把 clip_type 的英文 key 甩给用户看） */
  clipLabel(item) {
    const map = { voice: '🎙 一段话', audio: '🎙 一段话', original: '🎵 原声', image: '📷 照片', photo: '📷 照片', video: '🎬 视频', text: '✍️ 写下的' };
    return map[item && item.clip_type] || '素材';
  },

  /** 取素材筐（已排序，直接渲染）—— list 接口必须带 owner_id（书主人），10-01 起缺则直接拒 */
  refreshClips() {
    const { storyId, actorId } = this.data;
    if (!storyId) return;
    const owner = (app.globalData && app.globalData.ownerId) || this.data.ownerId || actorId;
    if (!owner) return;                 // 主人未知时宁可不查，也不用 viewer 冒充
    return callApi(
      '/api/echoes/clip/list?story_id=' + encodeURIComponent(storyId) +
      '&viewer_id=' + encodeURIComponent(actorId) +
      '&owner_id=' + encodeURIComponent(owner),
      'GET'
    )
      .then((data) => {
        // ★ 三链路：从服务端拉的素材也要能上字、能画条（字段归一，缺就补默认）
        const list = (data.clips || []).map((c) => Object.assign({}, c, {
          text: c.text || c.transcript || '',
          transcript: c.transcript || c.text || '',
          playable: (c.playable !== undefined)
            ? !!c.playable
            : (!!c.media_url && c.clip_type !== 'image' && c.clip_type !== 'photo' && c.clip_type !== 'video'),
          transcribed: (c.transcribed !== undefined)
            ? !!c.transcribed
            : !!(c.transcript || c.text),
          playing: false
        }));
        this.setData({ clips: list });
        // 最后一条说话的内容 = 上一句（供采访接话）
        for (let i = list.length - 1; i >= 0; i--) {
          if (list[i].transcript && (list[i].clip_type === 'voice' || list[i].clip_type === 'audio')) {
            this.setData({ lastTranscript: list[i].transcript, last_answer: list[i].transcript });
            try { wx.setStorageSync('last_answer', list[i].transcript); } catch (e) {}
            break;
          }
        }
      })
      .catch(() => this.setData({ clips: [] }));   // no_permission → 当作没有
  },

  // ==================== 语音 / 原声：按住说话 ====================

  /** 按住说话：开始录音（语音=要转文字；原声=只留声音） */
  onHoldStart() {
    if (this.data.type !== 'voice') return;
    // ★ 2026-11-26：没同意隐私政策时，微信会直接禁用录音 → 按下去等于白按。
    //   这里先查一次：还缺同意就把弹窗顶上来，并明说一句人话，不让老人对着没反应的按钮干按。
    if (wx.getPrivacySetting) {
      wx.getPrivacySetting({
        success: (r) => {
          if (r && r.needAuthorization) {
            const pg = this.selectComponent('#pg');
            if (pg && pg.check) pg.check();
            this.setData({ notice: '请先点「同意，开始说」，我才能记住您说的话' });
            wx.showToast({ title: '先点同意再说话', icon: 'none' });
          } else {
            this._startRecording();
          }
        },
        fail: () => this._startRecording()   // 查不到就照常录，不拦老人
      });
    } else {
      this._startRecording();
    }
  },

  /** 真正开录（原来是 onHoldStart 的正文，2026-11-26 拆出来给隐私检查复用） */
  _startRecording() {
    // ★ 2026-10-31 P0：不再 `if (!this.requireLogin()) return;`
    //   登录未就绪也照样开录；只把「登录在后台推进」这件事做掉，不挡录音。
    if (!this.data.actorId) {
      const uid = (app.globalData && app.globalData.userId) || '';
      if (uid) this.setData({ actorId: uid });
      else if (app.globalData && app.globalData.loginError) this.showLoginFailed(app.globalData.loginError);
      else app.ensureLogin().then(() => {
        const id = (app.globalData && app.globalData.userId) || '';
        if (id) { this.setData({ actorId: id }); this.ensureStory().then(() => this.drainPendingUploads()); }
      });
    } else {
      // ★ 没有筐就没有 story_id → 松手必失败。按下的瞬间就先保证有筐（异步，不挡录音）
      this.ensureStory().then(() => this.drainPendingUploads());
    }
    this._recStart = Date.now();
    // ★ 2026-12-01：记下这次是按哪种模式开的录。loadRecorder 回调是全局单例，
    //   松手时可能已经切了模式（或从采访页带过 type），不能到 onStop 才读 this.data.type。
    this._recIsOriginal = (this.data.type === 'original');
    this._recStopped = false;   // ★ 2026-10-31 补：松手标志，防 rm.onStop 重复触发把同一段记两遍
    this.setData({ recording: true, recSec: 0, recSecText: '00:00' });
    wx.vibrateShort && wx.vibrateShort();
    // ★ 11-23 补：秒数计时（最小闭环第一步）。每 200ms 对齐一次「按住时长」而不是自增，
    //   避免 setInterval 被后台挂起后秒数走偏；停止时一律清掉。
    this._clearRecTimer();
    this._recTimer = setInterval(() => {
      if (!this.data.recording) { this._clearRecTimer(); return; }
      // ★ 2026-11-27：老人常按到 15 分钟上限被系统自动停（onStop 已处理并落库），
      //   但页面 recording 还是 true、秒数继续往上爬 → 看着像"还在录"，其实早断了。
      //   上限一到就把状态收回，让老人知道这一句已经存下了。
      if (Date.now() - (this._recStart || Date.now()) >= MAX_REC_MS) {
        this.setData({ recording: false });
        this._clearRecTimer();
        return;
      }
      const sec = Math.floor((Date.now() - (this._recStart || Date.now())) / 1000);
      const was = this.data.recSec || 0;
      if (sec !== was || !this.data.recSecText) {
        const mm = String(Math.floor(sec / 60)).padStart(2, '0');
        const ss = String(sec % 60).padStart(2, '0');
        this.setData({ recSec: sec, recSecText: mm + ':' + ss });
      }
    }, 200);
    const rm = wx.getRecorderManager && wx.getRecorderManager();
    if (!rm) { this._recSupported = false; return; }
    this._recSupported = true;
    this._onStop = (res) => this._handleRecordStop(res);
    // ★ 11-23 修（真机高风险）：RecorderManager 是全局单例，每次按下都 onStop 注册一次会累积，
    //   第 N 次按住时同一段录音的回调会跑 N 次。先 off 掉上一次再注册。
    if (rm.offStop && this._boundStop) { try { rm.offStop(this._boundStop); } catch (e) {} }
    this._boundStop = this._onStop;
    rm.onStop(this._onStop);
    // ★ 11-23 补（真机高风险）：来电/切后台/被其他 App 抢麦克风 → 录音被系统掐断，
    //   此时 touchend 不会来也不会有 onStop。不处理就会卡在「松开」、秒数一直跑、老人以为还在录。
    //   处理：立刻把界面收起、清计时器、明说这段停下了（不静默）。
    if (rm.onInterruptionBegin) {
      if (rm.offInterruptionBegin && this._boundInterrupt) { try { rm.offInterruptionBegin(this._boundInterrupt); } catch (e) {} }
      this._boundInterrupt = () => {
        if (!this.data.recording) return;
        this.setData({ recording: false, recSec: 0, recSecText: '00:00' });
        this._clearRecTimer();
        this._recStart = 0;
        this._recDiscardNext = true;   // 掐断的这段不完整，别当正常录音上传
        this.setData({ notice: '刚才被别的事打断了，再按住说一次' });
      };
      rm.onInterruptionBegin(this._boundInterrupt);
    }
    // ★ 11-23 补：录音器报错（没授权麦克风/被占用）必须让老人看见，不能只有按钮在变
    if (rm.onError) {
      if (rm.offError && this._boundRecErr) { try { rm.offError(this._boundRecErr); } catch (e) {} }
      this._boundRecErr = (err) => {
        this.setData({ recording: false, recSec: 0, recSecText: '00:00' });
        this._clearRecTimer();
        this._recStart = 0;
        const msg = (err && /auth|deny|permission/i.test(String(err.errMsg || '')))
          ? '手机没允许用麦克风，去设置里打开就能录'
          : '录音没开起来，再试一次';
        this.setData({ notice: msg });
        wx.showToast({ title: msg, icon: 'none' });
      };
      rm.onError(this._boundRecErr);
    }
    rm.start({
      duration: MAX_REC_MS,              // 15 分钟上限（超了后端给分段 notice）；与秒数计时同一个常量
      sampleRate: 16000, numberOfChannels: 1,
      encodeBitRate: 48000, format: 'mp3'
    });
  },

  /** 松开：停止录音（原声文件必须一起上传，绝不能只传转写文本） */
  onHoldEnd() {
    if (!this.data.recording) return;
    this.setData({ recording: false });
    this._clearRecTimer();
    // ★ 2026-10-31 补：真机触点太短（<0.5s）时 onStop 的 duration 可能为 0，
    //   用按住时长兜底判「误碰」，避免把误碰当正常录音上传
    if (this._recStart && Date.now() - this._recStart < MIN_AUDIO_SEC * 1000) {
      this._recDiscardNext = true;           // 下一次 onStop 直接丢掉
      this._recStart = 0;
      const rm0 = wx.getRecorderManager && wx.getRecorderManager();
      if (rm0) rm0.stop();
      wx.showToast({ title: '像误碰了一下，再按住说话', icon: 'none' });
      return;
    }
    const rm = wx.getRecorderManager && wx.getRecorderManager();
    if (rm && this._recSupported) rm.stop();
    else wx.showToast({ title: '这台设备不支持录音', icon: 'none' });
  },

  /**
   * ★ 2026-10-31 三链路②③：把后端返回的一条素材「当场」塞进素材筐并上屏。
   * 不等 refreshClips 往返——老人松开手就要听见字、看见条。
   * data 形如 {clip_id, clip_type, transcript, media_url, playable, media_duration}
   */
  _applyClipResult(data) {
    if (!data) return;
    const one = {
      clip_id: data.clip_id || ('local_' + Date.now()),
      clip_type: data.clip_type || ('voice'),
      text: data.transcript || '',
      transcript: data.transcript || '',
      media_url: data.media_url || '',
      playable: !!data.playable || (!!data.media_url),
      media_duration: data.media_duration || 0,
      playing: false
    };
    // ★ 链③ 采访接话要用：老人刚说的那句必须落在 last_answer（前端不自己编）
    this.setData({
      clips: this.data.clips.concat([one]),
      lastTranscript: one.text,      // 页面上「刚才说的是」大字回显
      last_answer: one.text          // 交给 interview 页的上一句
    });
    try { wx.setStorageSync('last_answer', one.text || ''); } catch (e) {}
    // 真正的一条音频条：有地址才画
    if (one.playable && one.media_url) {
      this._ensureAudio(one.clip_id, one.media_url);
    }
  },

  // ==================== 音频条（链②：可回放） ====================

  /** 懒建 player：一条素材一个 innerAudioContext，避免互相抢 */
  _ensureAudio(id, url) {
    if (!wx.createInnerAudioContext) return null;
    this._players = this._players || {};
    // ★ 11-29 真机断点修复：后端回的是 /media/... 相对路径，InnerAudioContext 只认
    //   绝对地址（https/wxfile），直接塞相对路径真机上必 404 放不出声。
    //   这里统一过一遍 absUrl；并且若已有 player 但 src 是相对旧的，重建成绝对地址。
    const abs = api.absUrl(url);
    if (!abs) return null;
    const old = this._players[id];
    if (old) {
      if (old._absSrc === abs) return old;
      try { old.stop(); old.destroy(); } catch (err) {}
      delete this._players[id];
    }
    const p = wx.createInnerAudioContext();
    p._absSrc = abs;
    p.src = abs;
    p.onEnded(() => this._setPlaying(id, false));
    p.onStop(() => this._setPlaying(id, false));
    p.onError(() => {
      this._setPlaying(id, false);
      this.setData({ notice: '这段声音暂时放不出来，原件已经留着了' });
    });
    this._players[id] = p;
    return p;
  },

  _setPlaying(id, playing) {
    const clips = (this.data.clips || []).map((c) => {
      if (c.clip_id !== id) return c.playable ? Object.assign({}, c, { playing: false }) : c;
      return Object.assign({}, c, { playing: playing });
    });
    this.setData({ clips: clips });
  },

  /** 点音频条：放 / 停（同一个按钮，老人不用学第二下） */
  onTogglePlay(e) {
    const { id, url } = e.currentTarget.dataset;
    if (!id || !url) return;
    const p = this._ensureAudio(id, url);
    if (!p) { wx.showToast({ title: '这台设备放不了声音', icon: 'none' }); return; }
    const cur = (this.data.clips || []).filter((c) => c.clip_id === id)[0];
    if (cur && cur.playing) { p.pause(); this._setPlaying(id, false); return; }
    // 其他条先停，避免两条一起响
    Object.keys(this._players || {}).forEach((k) => {
      if (k !== id) { try { this._players[k].pause(); } catch (err) {} }
    });
    try { p.play(); this._setPlaying(id, true); } catch (err) {
      this.setData({ notice: '这段声音暂时放不出来，原件已经留着了' });
    }
  },

  /** ★ 11-23：秒数计时器清理（松手/误碰/页面卸载都必须清，否则后台一直跑） */
  _clearRecTimer() {
    if (this._recTimer) {
      clearInterval(this._recTimer);
      this._recTimer = null;
    }
  },

  onUnload() {
    this._clearRecTimer();
    // ★ 12-03：打字没按保存就走 → 先把字兜住（本地草稿+静默提交），再收尾
    try { this._flushTextDraft(); } catch (e) {}
    // ★ 2026-11-27：正在录时被返回/切页带走 → 录音管理器还在跑，且没人会来接这条结果。
    //   不主动停，下一次按住会被上一次的 onStop 抢先触发，老人看到的是"上一段"的字。
    if (this.data.recording) {
      this._recDiscardNext = true;             // 这条录音没人要了，别登记
      this.setData({ recording: false });
      const rm0 = wx.getRecorderManager && wx.getRecorderManager();
      if (rm0 && this._recSupported) { try { rm0.stop(); } catch (e) {} }
    }
    Object.keys(this._players || {}).forEach((k) => {
      try { this._players[k].destroy(); } catch (e) {}
    });
    this._players = {};
  },

  /** ★ 12-03：切后台（接电话/微信消息）也可能被系统回收，和退出走同一道兜底；
   *  但只落本地草稿——此刻人可能马上回来，不替他提前提交 */
  onHide() {
    const v = (this.data.text || '').trim();
    if (v) this._saveDraft(v);
  },

  /** 录音结束 → 本地校验 → 取上传址 → 上传 → 登记 */
  _handleRecordStop(res) {
    // ★ 2026-10-31 补：误碰丢弃（见 onHoldEnd）优先，其次一次按住只处理一次
    if (this._recDiscardNext) { this._recDiscardNext = false; return; }
    if (this._recStopped) return;
    this._recStopped = true;
    const { storyId, actorId } = this.data;
    // ★ 2026-12-01：用开录那一刻记下的模式，不读松手时的 this.data.type（可能已被切走）
    const isOriginal = (this._recIsOriginal === true);
    const path = (res && res.tempFilePath) || '';
    const size = (res && res.fileSize) || 0;
    const duration = (res && res.duration ? res.duration / 1000 : 0) || 0;

    // ① 本地校验：过短（误碰）
    if (duration && duration < MIN_AUDIO_SEC) {
      wx.showToast({ title: '像误碰了一下，再按住说话', icon: 'none' });
      return;
    }
    // ② 本地校验：超 20MB
    if (size > MAX_AUDIO_MB * 1024 * 1024) {
      wx.showToast({ title: '这段太长（超20MB）', icon: 'none' });
      return;
    }
    if (!path) { wx.showToast({ title: '没录上，再试一次', icon: 'none' }); return; }

    // ★ 松手时筐还没建好（弱网首次）→ 先存本地，筐好了自动补传，绝不弹「还没有故事」丢掉这段
    if (!this.data.storyId) {
      this._pendingDuration = duration;
      this._stashPending(path);
      this.ensureStory().then(() => this.drainPendingUploads());
      wx.showToast({ title: '声音留下了，正在存', icon: 'none' });
      return;
    }

    // ★ 2026-10-31 P0：身份没就绪 → 先存本地，别把这段丢掉
    const uidNow = this.data.actorId || (app.globalData && app.globalData.userId) || '';
    if (!uidNow) {
      this._pendingDuration = duration;
      this._stashPending(path);
      wx.showToast({ title: '已先存手机里，登录好自动上传', icon: 'none' });
      return;
    }

    const name = (path.split('/').pop()) || (isOriginal ? 'voice.m4a' : 'voice.mp3');
    const mime = /\.(m4a)$/i.test(name) ? 'audio/m4a'
      : /\.(wav)$/i.test(name) ? 'audio/wav'
      : /\.(amr)$/i.test(name) ? 'audio/amr' : 'audio/mpeg';

    wx.showLoading({ title: '保存中' });
    // ★ 2026-10-31 第二修：上传 + 登记走一条路（_uploadBytes → /storage/confirm）。
    //   原写法是「_uploadBytes 已 confirm 登记一次」+「再调 clip/audio 挂一次」= 同一条录音记两遍，
    //   且 clip/audio 不传 owner_id 会被权限判成无主。现在只走 confirm，返回的就是 clip 本体。
    this._uploadBytes(path, name, size, mime, isOriginal ? 'original' : 'audio', duration)
      .then((data) => {
        wx.hideLoading();
        // 三链路：后端 data 里已带 clip_id / transcript / media_url，当场落屏 + 画音频条
        if (data && (data.clip_id || data.media_url || data.transcript)) {
          const one = Object.assign({}, data, {
            clip_type: isOriginal ? 'original' : 'voice',
            playable: !!data.media_url,
            media_duration: duration
          });
          this._applyClipResult(one);
        }
        if (!isOriginal && data && data.transcribed) {
          this.setData({ notice: '' });
          wx.showToast({ title: '记下了，文字也出来了', icon: 'success' });
        } else if (!isOriginal || (data && data.transcribed === false)) {
          // 语音：transcribed=false 属预期（转写稍后），用灰/黄，不弹红叉
          this.setData({ notice: '原声已留下，文字稍后补' });
          wx.showToast({ title: '声音留下了', icon: 'none' });
        } else {
          this.setData({ notice: '' });
          wx.showToast({ title: '声音留下了', icon: 'success' });
        }
        this.refreshClips();
      })
      .catch((e) => {
        wx.hideLoading();
        if (e.code === 'upload_not_configured') { this.setData({ notice: '上传通道还没开，原声先存本地' }); return; }
        if (e.code === 'transcribe_failed') { this.setData({ notice: e.message || '文字没转上，原声已经留住了' }); return; } // 不算失败
        this.setData({ notice: '' });
        wx.showModal({ title: '没存上', content: e.message, showCancel: false });
      });
  },

  /**
   * 取上传地址 → wx.uploadFile 传字节 → /storage/confirm 登记 → 返回媒体地址
   * 2026-10-24 改（小鲸鱼后端 ebe9e0a）：
   *   ① 取址必须带 actor_id + kind（旧 /upload/url 缺 actor_id 会被后端拒）
   *   ② wx.uploadFile 只认 POST 表单，后端已改成 upload_form（字段名 file，key 在 URL）
   *   ③ 传完必须调 /storage/confirm 登记，否则素材不算入库；
   *      登记成功直接返回 media_url，**不再重复挂 clip**（避免一条素材记两次）
   */
  _uploadBytes(filePath, fileName, fileSize, mime, kind, durationSec) {
    const { storyId, actorId, ownerId } = this.data;
    const k = kind || 'image';
    let key = '';
    return api.uploadUrl(fileName, fileSize, mime, actorId, k)
      .then((up) => {
        key = (up && up.key) || '';
        const url = api.absUrl(up && up.upload_url);
        if (!url) return Promise.reject(new Error('上传通道还没开'));
        return new Promise((resolve, reject) => {
          wx.uploadFile({
            url: url, filePath: filePath, name: (up && up.form_field) || 'file',
            success: (r) => {
              let body = r.data;
              try { body = typeof body === 'string' ? JSON.parse(body) : body; } catch (err) {}
              // wx.uploadFile 的 statusCode 4xx/5xx 也走 success，必须自己判
              if (r.statusCode && (r.statusCode < 200 || r.statusCode >= 300)) {
                reject(new Error((body && body.error) || '上传失败，稍后再试')); return;
              }
              if (body && body.ok === false) {
                const e = new Error(body.error || '上传失败，稍后再试');
                e.code = body.code; reject(e); return;
              }
              resolve();
            },
            fail: () => reject(new Error('上传失败，稍后再试'))
          });
        });
      })
      .then(() => api.storageConfirm({
        actorId: actorId, key: key, kind: k, storyId: storyId,
        ownerId: ownerId || actorId,        // ★ owner_id 必带：后端拿它做权限根，缺了会被判无主
        duration: durationSec || 0,         // ★ 真实时长：转写/展示都靠它
        fileName: fileName, fileSize: fileSize, mime: mime,
        visibility: 'private'
      }))
      // ★ 返回整包登记结果（含 clip_id / transcribed / transcript），调用方判断用；
      //   同时把 media_url 转成可直接播的绝对地址挂回去
      .then((d) => {
        const out = Object.assign({}, d || {});
        out.media_url = api.absUrl(out.media_url || '');
        return out;
      });
  },

  // ==================== 文字 ====================

  /**
   * ★ 2026-12-02 sandy 真机实测（最重的一条）：
   *   「打字的那一块儿，打完字如果没有按保存，它就没了」
   *   这是当场可复现的数据丢失 —— 老人打完一大段，退出去/被打断/手抖按了返回，
   *   一个字都不剩。判据：**写下的东西不许丢，跟他按没按保存无关。**
   *
   *   做法（三道网，任一道兜住都不丢）：
   *     ① 边打边存草稿（本地 Storage，键带 storyId，节流 800ms）→ 退出/重进自动带回来
   *     ② 离开页面（onUnload / onHide）时若还有没存进后端的字 → **自动提交一次**
   *     ③ 重进页面时若有草稿 → 提示「上次写的一段还在」并回填
   *   注意：草稿只在「还没成功进后端」时保留；存成功了立刻清草稿，避免重复。
   */
  _draftKey() {
    return 'textDraft:' + (this.data.storyId || 'new');
  },

  _saveDraft(value) {
    const v = (value || '').trim();
    try {
      if (v) wx.setStorageSync(this._draftKey(), v);
      else wx.removeStorageSync(this._draftKey());
    } catch (e) { /* 存储满不阻断打字 */ }
  },

  _loadDraft() {
    try {
      const v = wx.getStorageSync(this._draftKey()) || '';
      if (v && !this.data.text) {
        this.setData({ text: v, notice: '上次写的一段还留着，直接按保存就行' });
      }
    } catch (e) {}
  },

  onTextInput(e) {
    const v = e.detail.value;
    this.setData({ text: v });
    // ① 边打边存（节流 800ms：老人逐字敲，太快写盘会卡）
    if (this._draftTimer) clearTimeout(this._draftTimer);
    this._draftTimer = setTimeout(() => this._saveDraft(v), 800);
  },

  /** ★ ② 没按保存也不能丢：离开页面时自动把没进后端的字提交掉 */
  _flushTextDraft() {
    const v = (this.data.text || '').trim();
    if (!v) return;
    // 立即落本地（同步、先保命），再尝试提交后端
    this._saveDraft(v);
    if (this.data.type !== 'text') return;
    // 不等回调（页面要走了），直接发起；成功自己会清草稿
    this.saveText({ silent: true });
  },

  /** 挂文字素材 → POST /api/echoes/clip/text
  /** ★ 12-02：silent=true 表示「页面要走时自动提交」，不弹 loading/弹窗打扰老人
   *  ★ 12-03：silent 这条路原先只挡了 loading 和两处 modal —— 成功仍 toast「已记下」、
   *   清空输入框、往素材筐里塞一条、还 refreshClips 打一次网络。
   *   真机场景是「老人点了返回、页面正在销毁」，此刻弹 toast 会挂到新页面上，
   *   setData 落到已销毁的页面 → 表现成「退出去后莫名弹个已记下」。
   * 现在 silent 走独立收尾：**只提交、只清本地草稿、不动界面**。
  saveText(opts) {
    const silent = !!(opts && opts.silent);
    const { actorId, text } = this.data;
    if (!this.requireLogin()) return;
    if (!text || !text.trim()) { if (!silent) wx.showToast({ title: '说点什么再存', icon: 'none' }); return; }
    const submitting = (text || '').trim();
    // ★ 没筐先建筐（原逻辑弹「还没有故事」，等于把用户挡在门外）
    this.ensureStory().then((sid) => {
      if (!sid) { if (!silent) wx.showModal({ title: '没存上', content: '还没连接上服务器，稍等一下再存', showCancel: false }); return; }
      if (!silent) wx.showLoading({ title: '保存中' });
      callApi('/api/echoes/clip/text', 'POST', {
        owner_id: this.data.ownerId || actorId,
        story_id: sid, actor_id: actorId, text: text, caption: ''
      })
        .then((d) => {
          // ★ 12-03：silent = 页面正在退，只把草稿消掉（这段已经进后端了），界面一个字都不动
          if (silent) {
            try { wx.removeStorageSync(this._draftKey()); } catch (err) {}
            return;
          }
          wx.hideLoading();
          wx.showToast({ title: '已记下', icon: 'success' });
          // ★ 2026-12-01 最小闭环第 3/4 环：打字这条路原先存完就只 toast 一下，
          //   打完的字既没上屏、也没有可点的条目，老人看不出「我写的到底进没进去」。
          //   现在和后端返回的清洁后正文（d.text）一起当场落进素材筐。
          //   ⚠️ 文字要用后端清洗过的那个（d.text），不是本地原始输入——日期/语气词已在后端规整。
          if (d && d.clip_id) {
            const one = {
              clip_id: d.clip_id,
              clip_type: d.clip_type || 'text',
              text: (d.text || text || '').trim(),
              transcript: '',
              media_url: '',
              playable: false,      // 文字没有声音，不能画播放条
              media_duration: 0,
              playing: false
            };
            this.setData({ clips: this.data.clips.concat([one]) });
          }
          this.setData({ text: '' });
          this.refreshClips();
        })
        .catch((e) => {
          // ★ 12-03：silent 失败 → 页面已经走了，别弹任何东西；本地草稿还在（_flushTextDraft 先落的），
          //   老人下次进来 _loadDraft 会原样带回来，一个字都不丢。
          if (silent) return;
          wx.hideLoading();
          if (e.code === 'empty_text') { wx.showToast({ title: '说点什么再存', icon: 'none' }); return; }
          wx.showModal({ title: '没存上', content: e.message, showCancel: false });
        });
    });
  },

  // ==================== 照片 / 视频（合并成一个入口）====================

  /**
   * 加号：直接跳系统图库/相机，不发明中间页（sandy 拍板：当场录 + 相册传）
   *
   * ★ 11-10 改：照片和视频并成一个入口（sandy：「照片和视频是可以放在一个框框里头的」）。
   *   mediaType 传 ['image','video'] → 系统图库两边都能选，不用先选"我要照片还是视频"。
   *   count 取视频上限 1 条/次（一次选 9 张+1 条视频会让老人迷糊，也不好上传）。
   *   回来按 f.fileType 判：image → 'image'，video → 'video'。
   */
  onPlusPick(e) {
    if (!this.requireLogin()) return;
    wx.chooseMedia({
      count: 1,
      mediaType: ['image', 'video'],
      sourceType: ['album', 'camera'],
      maxDuration: 600,
      success: (res) => {
        (res.tempFiles || []).forEach((f) => {
          const size = f.size || 0;
          const isVideo = (f.fileType === 'video') ||
            /\.(mp4|mov|m4v|avi|3gp)$/i.test(f.tempFilePath || '');
          const kind = isVideo ? 'video' : 'image';
          if (isVideo && size > MAX_VIDEO_MB * 1024 * 1024) {
            wx.showToast({ title: '视频太大（超200MB）', icon: 'none' });
            return;
          }
          const item = { kind, path: f.tempFilePath, size };
          this.setData({ mediaList: this.data.mediaList.concat([item]) });
          if (kind === 'image') this._uploadPhoto(item);
          else this._uploadVideo(item, f);
        });
      },
      fail: (err) => {
        // 用户主动取消不算错（wx.chooseMedia: errMsg 含 cancel）；真失败必须出声
        const msg = (err && err.errMsg) || '';
        if (/cancel/i.test(msg)) return;
        wx.showToast({ title: '没能打开相册，请再点一次', icon: 'none' });
      }
    });
  },

  /** ★ 11-10：点缩略图能看大图/放视频（sandy 报「点了点不进去」） */
  onPreviewMedia(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const item = (this.data.mediaList || [])[idx];
    if (!item || !item.path) return;
    if (item.kind === 'video') {
      wx.previewMedia({
        sources: this.data.mediaList
          .filter((m) => m && m.path)
          .map((m) => ({ url: m.path, type: m.kind === 'video' ? 'video' : 'image' })),
        current: Math.max(0, idx),
        fail: () => wx.previewImage({ urls: [item.path], current: item.path })
      });
      return;
    }
    wx.previewImage({
      urls: this.data.mediaList.filter((m) => m && m.kind === 'image' && m.path).map((m) => m.path),
      current: item.path,
      fail: () => wx.previewImage({ urls: [item.path], current: item.path })
    });
  },

  /** ★ 11-10：选错了能删掉（老人手滑选错很常见） */
  onDelMedia(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const list = (this.data.mediaList || []).slice();
    if (idx < 0 || idx >= list.length) return;
    list.splice(idx, 1);
    this.setData({ mediaList: list });
  },

  /**
   * ★ 11-21 P0：照片/视频曾经的静默失败
   *   原写法 `if (!storyId) return;` —— 新用户进采集页时 ensureStory 还在路上（弱网更慢），
   *   chooseMedia 回来 storyId 仍是空 → 直接 return，不传、不提示、缩略图还挂在页面上，
   *   老人以为存下了，退出后照片就没了。这违反「最小闭环」也违反「禁静默 fail」。
   *   现在：没筐先等筐（ensureStory 幂等），筐好了照常传；真等不到才明确出声。
   */
  _uploadPhoto(item) {
    this.ensureStory().then((sid) => {
      if (!sid) {
        wx.showModal({ title: '照片没存上', content: '还没连上服务器，稍等一下再选一次', showCancel: false });
        return;
      }
      const name = (item.path || '').split('/').pop() || '';
      const mime = /\.(png)$/i.test(name) ? 'image/png'
        : /\.(heic)$/i.test(name) ? 'image/heic'
        : /\.(webp)$/i.test(name) ? 'image/webp' : 'image/jpeg';
      this._uploadBytes(item.path, name, item.size || 0, mime, 'image')
        .then(() => this.refreshClips())
        .catch((e) => {
          wx.showModal({ title: '照片没存上', content: e.message || '稍后再试', showCancel: false });
        });
    });
  },

  /** 视频：_uploadBytes 内已走「取址 → POST 表单上传 → confirm 登记（kind=video，缩略图作 cover）」 */
  _uploadVideo(item, file) {
    // ★ 11-21 同 _uploadPhoto：不许因 storyId 还没就绪就静默丢弃视频
    this.ensureStory().then((sid) => {
      if (!sid) {
        wx.showModal({ title: '视频没存上', content: '还没连上服务器，稍等一下再选一次', showCancel: false });
        return;
      }
      const name = (item.path || '').split('/').pop() || '';
      const mime = /\.(mov)$/i.test(name) ? 'video/quicktime'
        : /\.(m4v)$/i.test(name) ? 'video/x-m4v' : 'video/mp4';
      wx.showLoading({ title: '上传中' });
      this._uploadBytes(item.path, name, item.size || 0, mime, 'video')
        .then(() => {
          wx.hideLoading();
          wx.showToast({ title: '视频存下了', icon: 'success' });
          this.refreshClips();
        })
        .catch((e) => {
          wx.hideLoading();
          wx.showModal({ title: '视频没存上', content: e.message || '稍后再试', showCancel: false });
        });
    });
  },

  // ==================== 保存 ====================

  /** 保存：文字走文字接口；照片/视频在选择时已上传登记；语音/原声在松手时已完成 */
  onSave() {
    if (this.data.type === 'text') { this.saveText(); return; }
    if (this.data.type === 'voice') {
      // ★ 不再回「按住说话就存下来了」这种打太极的话：如实说清当前有什么、还差什么
      const n = (this.data.clips || []).length;
      if (n > 0) {
        wx.showToast({ title: '已经存下 ' + n + ' 项了', icon: 'success' });
      } else {
        this.setData({ notice: '还没录上：按住那个大按钮说话，松手就存' });
        wx.showToast({ title: '还没录到声音', icon: 'none' });
      }
      return;
    }
    wx.showToast({ title: '已保存', icon: 'success' });
  },

  /** ★ 把这一篇做成一张图（kind=story，target_id=storyId） */
  onOpenCard() {
    const sid = this.data.storyId;
    if (!sid) { wx.showToast({ title: '还没有故事', icon: 'none' }); return; }
    wx.navigateTo({
      url: `/pages/card/card?kind=story&target_id=${encodeURIComponent(sid)}`,
      fail: () => {
        wx.showToast({ title: '没打开，请再点一次', icon: 'none' });
      }
    });
  }
});
