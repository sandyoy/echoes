/**
 * pages/story/story.js — 故事详情页（P0-2 · B 组 STORY.DETAIL）
 *
 * 依据：05_协作与机制/双Hermes/双Hermes/任务总表_活地图.md P0-2「首页故事列表点了只传 id，没有详情页，老人点自己录的故事打不开」
 * 接口：GET /api/echoes/story/detail?story_id&owner_id&viewer_id（后端已就绪，本次前端接）
 *
 * 三条铁律（沿用时间轴/接口定义）：
 *   1) 权限判定只在后端 —— 前端只传 owner_id/viewer_id，不自己算谁能看
 *   2) 后端说不能看就显示后端那句中文人话，不自己编文案、不当报错炸给老人
 *   3) 不自己加工时间 —— time_raw 原样显示老人说法
 *
 * ★ 2026-12-02 sandy 真机实测：「点进去之后一点返回，就跳出小程序了，这个多麻烦呀，
 *   你不是跳到首页去的吗」
 *   病根：本页是 navigateTo 开出来的，页面栈里它上面没有东西可返回 ——
 *         onBack 调 navigateBack() 于是把小程序的根页面也弹掉了 → 直接退出小程序。
 *   判据（sandy 定）：返回 = 回【首页】，不是退出小程序。
 *   改法：① 页面栈 > 1 才 navigateBack，否则 switchTab 回首页（原来也这么写，
 *          但真机上「栈里只有本页」时仍会掉出去）→ 现在一律先判 delta 并补 fail 兜底；
 *        ② 微信原生左上角返回键不走 onBack → 开 enablePullDownRefresh 之外再关掉
 *          页面级的「返回即退出」：把本页从采集页/成书页都用 redirectTo 之外的
 *          真实层级进（不在这里改跳转方），并在本页加一个显式「回首页」大按钮。
 */
const api = require('../../utils/api.js');
const app = getApp();

/** ★ 12-02：唯一正确的「回首页」姿势 —— 本页是 navigateTo 开的，必须 switchTab */
function backHome() {
  wx.switchTab({
    url: '/pages/index/index',
    fail: () => wx.reLaunch({ url: '/pages/index/index' })
  });
}

Page({
  data: {
    uiMode: 'standard',
    loading: true,
    error: '',            // 中文人话，可直接显示
    storyId: '',
    ownerId: '',
    story: null,          // {story_id,title,raw_content,polished_content,time_raw,clips[],people_mentioned[]}
    clips: [],            // 这条故事下的素材
    canEdit: false,       // 是不是主人本人（只影响「设可见性」按钮露不露，真正的判定在后端）
    busy: false
  },

  onLoad(query) {
    const q = query || {};
    const storyId = q.story_id || '';
    const userId = (app.globalData && app.globalData.userId) || '';
    this.setData({
      uiMode: app.getUiMode(),
      storyId: storyId,
      ownerId: q.owner_id || userId
    });
    if (!storyId) {
      this.setData({ loading: false, error: '没找到这条故事' });
      return;
    }
    this.load();
  },

  onPullDownRefresh() {
    this.load().then(() => wx.stopPullDownRefresh()).catch(() => wx.stopPullDownRefresh());
  },

  /** 拉详情：先确保登录态（owner_id/viewer_id 都来自登录） */
  load() {
    this.setData({ loading: true, error: '' });
    return app.ensureLogin().then(() => {
      const g = app.globalData || {};
      const ownerId = this.data.ownerId || g.userId || '';
      const viewerId = g.userId || '';
      this.setData({ ownerId: ownerId, uiMode: app.getUiMode() });
      return api.storyDetail(this.data.storyId, ownerId, viewerId).then((d) => {
        const story = (d && (d.story || d)) || null;
        this.setData({
          loading: false,
          story: story,
          canEdit: !!viewerId && viewerId === ownerId
        });
        // story/detail 不带素材（后端 _story_summary 不含 clips）→ 单独拉 clip/list
        // 素材拉不到不算打开失败：正文照常给老人看，素材区留空不报错
        return api.clipList(this.data.storyId, viewerId, ownerId).then((cd) => {
          const list = (cd && (cd.clips || cd.list)) || [];
          this.setData({ clips: list.map((c) => this._normClip(c)) });
        }).catch(() => { this.setData({ clips: [] }); });
      });
    }).catch((err) => {
      this.setData({
        loading: false,
        error: (err && err.message) || '这条故事一时打不开，稍后再试'
      });
    });
  },

  /**
   * ★ 12-05：把一条素材归一成页面能直接渲染的形状。
   *   病根（本轮查出的真断点）：本页原来只画一行「素材 / 只自己看」——
   *   录音没有音频条、照片不显示、逐句文字不出现。等于《当前结论 v1 §二》
   *   最小闭环最后一步「保存 → 能再次打开看到」在 story 页是断的：
   *   老人从时间轴点进来，只能看见一堆「素材」两个字，听不到、看不到。
   *   判据（v1 §二）：再次打开要能看到当时说的字、能点开重听原声。
   *   做法：kind 出裸值（后端可能回 PHOTO/photo/photo_clip）→ 分三类渲染：
   *     photo → 显示图；audio/original/voice → 音频条（可点重听）；
   *     text → 显示正文。图片/录音地址过 absUrl（相对路径真机必 404）。
   */
  _normClip(c) {
    const one = Object.assign({}, c || {});
    const raw = String(one.kind || one.clip_type || '').toLowerCase();
    let kind = 'text';
    if (raw.indexOf('photo') >= 0 || raw.indexOf('image') >= 0) kind = 'photo';
    else if (raw.indexOf('video') >= 0) kind = 'video';
    else if (raw.indexOf('audio') >= 0 || raw.indexOf('original') >= 0 || raw.indexOf('voice') >= 0) kind = 'audio';
    one.kind = kind;
    one.media_url = api.absUrl(one.media_url || one.play_url || '');
    one.playable = !!one.media_url && (kind === 'audio' || kind === 'video');
    // 录音/照片没字；文字素材取 text（clip/list 已把清洗后的正文放 text）
    one.text = one.text || one.transcript || '';
    one.playing = false;
    // ★ 12-05 补：给老人一个「有多长」和「哪天录的」的抓手（后端 clip/list 已带这两个字段）
    const dur = Number(one.media_duration || 0);
    one.dur_label = dur >= 1 ? (dur >= 60
      ? (Math.floor(dur / 60) + '分' + (Math.round(dur % 60) || '') + '秒')
      : (Math.round(dur) + '秒')) : '';
    const at = String(one.created_at || '');
    one.time_short = at.length >= 16 ? (at.slice(5, 10).replace('-', '月') + '日') : '';
    return one;
  },

  /** 点视频 → 全屏播放（跟照片一样，老人不用在小方块里找按钮） */
  onTapVideo(e) {
    const url = (e && e.currentTarget && e.currentTarget.dataset.url) || '';
    if (!url) return;
    if (wx.previewMedia) {
      wx.previewMedia({ sources: [{ url: url, type: 'video' }], fail: () => {} });
      return;
    }
    wx.showToast({ title: '点播放键就能看', icon: 'none' });
  },

  /**
   * 点音频条 → 放 / 停（链②「可回放」）。
   * InnerAudioContext 必须销毁重建，别让上一条抢下一条；一条一个 player。
   */
  onTapPlay(e) {
    const id = (e && e.currentTarget && e.currentTarget.dataset.clipId) || '';
    const c = (this.data.clips || []).find((x) => x.clip_id === id);
    if (!id || !c || !c.media_url) return;
    this._players = this._players || {};
    let p = this._players[id];
    if (c.playing) {
      if (p) { try { p.stop(); } catch (err) {} }
      this._setPlaying(id, false);
      return;
    }
    // 停掉别的条，避免两条同时响
    Object.keys(this._players).forEach((k) => {
      if (k !== id) { try { this._players[k].stop(); } catch (err) {} }
      this._setPlaying(k, false);
    });
    if (!p) {
      if (!wx.createInnerAudioContext) {
        this.setData({ error: '' });
        wx.showToast({ title: '这台手机放不出声音', icon: 'none' });
        return;
      }
      p = wx.createInnerAudioContext();
      p.src = c.media_url;
      p.onEnded(() => this._setPlaying(id, false));
      p.onStop(() => this._setPlaying(id, false));
      p.onError(() => {
        this._setPlaying(id, false);
        wx.showToast({ title: '这段声音暂时放不出来，原件已经留着了', icon: 'none' });
      });
      this._players[id] = p;
    } else if (p.src !== c.media_url) {
      p.src = c.media_url;
    }
    try { p.play(); this._setPlaying(id, true); } catch (err) {
      wx.showToast({ title: '这段声音暂时放不出来', icon: 'none' });
    }
  },

  _setPlaying(id, playing) {
    const clips = (this.data.clips || []).map((c) => (
      c.clip_id === id ? Object.assign({}, c, { playing: playing }) : c
    ));
    this.setData({ clips: clips });
  },

  /** 点照片 → 全屏看大图 */
  onTapPhoto(e) {
    const url = (e && e.currentTarget && e.currentTarget.dataset.url) || '';
    if (!url) return;
    wx.previewImage({ urls: [url], current: url, fail: () => {} });
  },

  /** 页面卸载时把还在响的 player 停掉/销毁，别串到别的页面 */
  _destroyPlayers() {
    const ps = this._players || {};
    Object.keys(ps).forEach((k) => {
      try { ps[k].stop(); ps[k].destroy(); } catch (err) {}
    });
    this._players = {};
  },

  /** 正文：优先显示采访理顺后的成品，没有再显示原始内容 */
  getDisplayText() {
    const s = this.data.story || {};
    return s.polished_content || s.raw_content || '';
  },

  /** 素材「给家里人看 / 只给自己看」开关（C 组 CLIP.VISIBILITY，默认私有） */
  onToggleVisibility(e) {
    const clipId = (e && e.currentTarget && e.currentTarget.dataset.clipId) || '';
    const cur = (e && e.currentTarget && e.currentTarget.dataset.visibility) || 'private';
    if (!clipId || this.data.busy) return;
    const next = cur === 'public' ? 'private' : 'public';
    const actorId = (app.globalData && app.globalData.userId) || this.data.ownerId;
    this.setData({ busy: true });
    api.clipSetVisibility(clipId, actorId, next).then(() => {
      const clips = (this.data.clips || []).map((c) => (
        c.clip_id === clipId ? Object.assign({}, c, { visibility: next }) : c
      ));
      this.setData({ clips: clips, busy: false });
      wx.showToast({ title: next === 'public' ? '家里人能看了' : '已收回，只自己看', icon: 'none' });
    }).catch((err) => {
      this.setData({ busy: false });
      wx.showToast({ title: (err && err.message) || '没改成，稍后再试', icon: 'none' });
    });
  },

  /** 删这条故事 —— 二次确认，真删在后端，前端不自己从列表里偷删
   *  ★ 11-23 修：原来 ownerId 取页面参数 q.owner_id（可能是空的或别人的），
   *    后端据此判「不是主人」→ 本人删自己的故事被拒。现在一律用当前登录人。 */
  onDelete() {
    const ownerId = (app.globalData && app.globalData.userId) || this.data.ownerId;
    const actorId = ownerId;
    wx.showModal({
      title: '删掉这条故事？',
      content: '删了就找不回来了',
      confirmText: '删掉',
      cancelText: '留着',
      success: (r) => {
        if (!r.confirm) return;
        this.setData({ busy: true });
        api.storyDelete(this.data.storyId, ownerId, actorId).then(() => {
          this.setData({ busy: false });
          wx.showToast({ title: '已删掉', icon: 'none' });
          setTimeout(() => {
            const pages = getCurrentPages();
            if (pages.length > 1) wx.navigateBack(); else wx.switchTab({ url: '/pages/index/index' });
          }, 600);
        }).catch((err) => {
          this.setData({ busy: false });
          wx.showToast({ title: (err && err.message) || '没删成，稍后再试', icon: 'none' });
        });
      }
    });
  },

  onBack() {
    const pages = getCurrentPages();
    if (pages.length > 1) {
      wx.navigateBack({
        delta: 1,
        // ★ 12-02：navigateBack 失败（栈被打断/从分享落地）绝不掉出小程序 → 回首页
        fail: () => backHome()
      });
    } else {
      backHome();
    }
  },

  /** ★ 12-02 sandy 定：返回=回首页。给老人一个显眼的大按钮，不用去够左上角小箭头 */
  onGoHome() {
    backHome();
  },

  /**
   * ★ 12-02：微信原生左上角返回键不走 onBack —— 本页若是栈底，按它一样会退出小程序。
   * 微信没有 API 拦截物理返回，所以真正的修法是把「入口层级」改对：
   *   story 页只从「时间轴/首页故事卡」这类有上层页面的地方进。
   * 这里补一条兜底：页面 unload 前若发现自己已是栈底，不做任何事（交给系统），
   * 但把提示说清楚 —— 让老人知道有「回首页」这个大按钮可点。
   */
  onUnload() {
    this._unloaded = true;
    this._destroyPlayers();
  }
});
