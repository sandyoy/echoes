"""
往事可追忆 - 素材采集接口（handler 层）v1.0
第1期 B 线：文字 / 图片（本日）→ 语音 / 视频（09-29）

=== 为什么是「handler 层」而不是直接写 FastAPI 路由 ===
实测环境（backend/README_运行环境.md）：这台机器上 **没有 fastapi / pydantic**，
系统 pip 被锁装不上。所以：
  - 本文件只写**纯函数 handler**：入参出参都是普通 dict，不 import 任何 web 框架；
  - 框架适配器（FastAPI 路由）见 `api_adapter_fastapi.py`，**在能装 fastapi 的机器上**一行一挂即可；
  - 好处：handler 现在就能实测（见 selftest_collect_api.py），不会因为装不上框架而卡死。

=== 对照需求书 v2.4 ===
第2节「一条故事 = 一个素材筐」 → attach_clip 已在 permissions.py 落地，
本文件在它之上补：素材的**采集入口**（谁传的、传什么、多大、多长）与**校验**。

=== 设计铁律 ===
1. handler 不自己开 session —— 由调用方传 db（便于测试与事务控制）
2. 所有 handler 返回统一信封 {"ok": bool, "data": {...}, "error": "..."}，
   绝不一异常抛穿到 web 层（微信小程序要的是可读中文提示，不是 traceback）
3. 语音/原声**必须保留原声**（v2.4 铁律）——校验在 permissions.attach_clip 里已有，
   这里再前置拦一次，避免先落库再报错
4. 图片上传必须给 size / mime 校验：太大、非图片直接拒（老人手机上大图很多）
5. 绝不静默丢素材：任何拒绝都要带原因
"""

import os
import math

from permissions import attach_clip, list_clips, can_add_clip, can_view_story, visible_clips
from models import SessionLocal, Story, Clip, ClipType, init_db


# ============================================================
# 一、统一信封
# ============================================================

def ok(data=None, **extra):
    d = {"ok": True, "data": data if data is not None else {}}
    d.update(extra)
    return d


def fail(msg: str, code: str = "bad_request", **extra):
    d = {"ok": False, "error": msg, "code": code, "data": {}}
    d.update(extra)
    return d


# ============================================================
# 二、常量（校验用；不是价格那种"后台可配"，是物理上限）
# ============================================================

MAX_IMAGE_MB = 20                      # 单张照片上限（v2.4 未规定，按微信小程序实操取20MB）
MAX_IMAGE_BYTES = MAX_IMAGE_MB * 1024 * 1024
ALLOWED_IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp", ".heic", ".gif", ".bmp"}
ALLOWED_IMAGE_MIME = {
    "image/jpeg", "image/png", "image/webp", "image/heic",
    "image/heif", "image/gif", "image/bmp",
}

MAX_TEXT_CHARS = 20000                 # 单件文字上限：防呆，不是业务限制
MAX_CAPTION_CHARS = 200                # 照片说明（配文），一屏能读完


# ============================================================
# 三、handler：文字素材
# ============================================================

def api_add_text_clip(
    db,
    *,
    story_id: str,
    owner_id: str,
    actor_id: str,
    text: str,
    caption: str = "",
    visibility: str = "",
    source_type: str = "",
    ref_from_id: str = "",
    ref_author_name: str = "",
) -> dict:
    """
    往里挂一件**文字**素材。

    入参：
      story_id  —— 挂到哪条故事（必填）
      owner_id  —— 这本书的主人（权限判定的根）
      actor_id  —— 谁在传（老人自己 / 子女 / 故事里的人）
      text      —— 正文
      caption   —— 可选小标题
      visibility/source_type/ref_*  —— v3.0 §1.3 来路字段（第1期起必带；缺省=默认私有+原创）

    返回：{"ok": True, "data": {"clip_id":..., "sort_order":...}}
    """
    if not story_id:
        return fail("缺少 story_id", "missing_story_id")
    if not text or not text.strip():
        return fail("文字内容不能为空", "empty_text")
    if len(text) > MAX_TEXT_CHARS:
        return fail(f"文字太长了（上限{MAX_TEXT_CHARS}字）", "text_too_long")
    if source_type and str(source_type).strip().lower() not in ("", "origin", "quote"):
        return fail("source_type 只能是 origin（原创）或 quote（引用）", "bad_source_type")

    # 权限前置：能不能往这条故事里添（v2.4：能看就能添）
    if not can_add_clip(db, owner_id=owner_id, viewer_id=actor_id, story_id=story_id):
        return fail("你没有权限往这条故事里补充内容", "no_permission")

    try:
        clip = attach_clip(
            db,
            story_id=story_id,
            clip_type=ClipType.TEXT,
            text=text.strip(),
            caption=(caption or "")[:MAX_CAPTION_CHARS],
            created_by=actor_id,
            visibility=visibility or None,
            source_type=source_type or None,
            ref_from_id=ref_from_id or "",
            ref_author_name=ref_author_name or "",
        )
    except ValueError as e:
        return fail(str(e), "attach_failed")

    # ★ 2026-11-20 补（治「这段还没起名」/「（无题）时间待定」的老病根）：
    #   原来「补标题+补年份」只挂在「语音转写成功」那一个入口上 →
    #   打字保存 / 加照片保存根本不触发 → 标题永远空,界面只能显示兜底。
    #   现在文字素材一落库就顺手补一次（只填空位，用户填过的不动）。
    try:
        from collect_av import _sync_raw_content_from_clips, _enrich_story_meta
        _sync_raw_content_from_clips(db, story_id)
        _enrich_story_meta(db, story_id)
    except Exception:
        import logging
        logging.getLogger(__name__).warning(
            "文字落库后补标题失败 story_id=%s", story_id, exc_info=True)

    return ok({
        "clip_id": clip.id,
        "story_id": clip.story_id,
        "clip_type": clip.clip_type.value,
        "sort_order": clip.sort_order,
        # ★ 2026-12-01：回传落库后的正文（清洗后的）。前端打字这条路要「当场把字落屏」，
        #   原来这里只给 clip_id，前端只能拿本地原始输入去显示、或等 list 往返——
        #   弱网下老人看到的是「写完了但屏幕上啥也没有」。给 text 让前端一次拿全。
        "text": clip.text or "",
        "visibility": clip.visibility.value,
        "source_type": clip.source_type.value,
        "provider_id": clip.provider_id or "",
        "created_at": clip.created_at.isoformat() if clip.created_at else "",
    }, message="文字已记下")


# ============================================================
# 四、handler：图片素材
# ============================================================

def validate_image(*, file_name: str, file_size: int, mime: str = "") -> tuple:
    """
    图片前置校验。返回 (是否通过, 原因)。
    拆出来单测（不碰库），是这份接口最容易被前端传错的地方。
    """
    ext = os.path.splitext(file_name or "")[1].lower()
    if ext and ext not in ALLOWED_IMAGE_EXT:
        return False, f"不支持的图片格式：{ext}（支持 jpg/png/webp/heic 等）"
    if not ext:
        # 无扩展名时只能靠 mime 判；mime 也拿不到就不放行（宁可拒错，不可放进非图片）
        if mime not in ALLOWED_IMAGE_MIME:
            return False, "认不出这是图片（既没有可识别的扩展名，也没有图片类型标识）"
    if file_size is None or file_size <= 0:
        return False, "图片是空的（文件大小为0）"
    if file_size > MAX_IMAGE_BYTES:
        got = math.ceil(file_size / 1024 / 1024)
        return False, f"图片太大了（{got}MB，上限{MAX_IMAGE_MB}MB）"
    return True, ""


def api_add_photo_clip(
    db,
    *,
    story_id: str,
    owner_id: str,
    actor_id: str,
    media_url: str,
    file_name: str = "",
    file_size: int = 0,
    mime: str = "",
    cover_url: str = "",
    caption: str = "",
    visibility: str = "",
    source_type: str = "",
    ref_from_id: str = "",
    ref_author_name: str = "",
) -> dict:
    """
    往里挂一件**照片**素材。

    说明：本接口**只管登记**（media_url 已由上传通道拿到）。
    真正的字节上传走 `api_upload_url()` 拿到的上传地址（见第六节），
    这样接口自测不需要真传文件，也能验证业务规则。
    """
    if not story_id:
        return fail("缺少 story_id", "missing_story_id")
    if not media_url:
        return fail("缺少图片地址（media_url）", "missing_media_url")

    passed, why = validate_image(file_name=file_name, file_size=file_size, mime=mime)
    if not passed:
        return fail(why, "invalid_image")

    if not can_add_clip(db, owner_id=owner_id, viewer_id=actor_id, story_id=story_id):
        return fail("你没有权限往这条故事里补充内容", "no_permission")

    try:
        clip = attach_clip(
            db,
            story_id=story_id,
            clip_type=ClipType.PHOTO,
            media_url=media_url,
            media_size=file_size,
            cover_url=cover_url or media_url,   # 没缩略图时先用原图顶
            caption=(caption or "")[:MAX_CAPTION_CHARS],
            created_by=actor_id,
            visibility=visibility or None,
            source_type=source_type or None,
            ref_from_id=ref_from_id or "",
            ref_author_name=ref_author_name or "",
        )
    except ValueError as e:
        return fail(str(e), "attach_failed")

    # ★ 2026-11-20 同 collect_api.api_add_text_clip：照片落库也补一次标题/年份。
    #   （照片本身没有文字，但这条故事可能已经有文字素材 → 顺手把空标题补上）
    try:
        from collect_av import _sync_raw_content_from_clips, _enrich_story_meta
        _sync_raw_content_from_clips(db, story_id)
        _enrich_story_meta(db, story_id)
    except Exception:
        import logging
        logging.getLogger(__name__).warning(
            "照片落库后补标题失败 story_id=%s", story_id, exc_info=True)

    return ok({
        "clip_id": clip.id,
        "story_id": clip.story_id,
        "clip_type": clip.clip_type.value,
        "sort_order": clip.sort_order,
        "media_url": clip.media_url,
        "cover_url": clip.cover_url,
        "visibility": clip.visibility.value,
        "provider_id": clip.provider_id or "",
    }, message="照片已存下")


# ============================================================
# 五、handler：取一条故事的素材筐
# ============================================================

def api_list_clips(db, *, story_id: str, owner_id: str, viewer_id: str) -> dict:
    """
    前端进故事详情页时拉这个：这条故事现在有哪些素材（按顺序）。
    权限：看不到就不给（且不告诉"存在但你没权限"，直接空列表 = 不泄露）。

    v3.0 §1.2：在「可见范围」之上再过一层**公开/私有闸门**——
      私有素材只有提供人自己能看到；别人（含被提及者）看不到。
    一条素材能看 = 能看这条故事 AND 这条素材对该查看者公开（或查看者就是提供人）。
    """
    if not story_id:
        return fail("缺少 story_id", "missing_story_id")
    if not can_view_story(db, owner_id=owner_id, viewer_id=viewer_id, story_id=story_id):
        return fail("看不到这条故事", "no_permission")

    clips = visible_clips(db, story_id=story_id, owner_id=owner_id, viewer_id=viewer_id)
    items = []
    for c in clips:
        media_url = c.media_url or ""
        # ★ 2026-10-31 三链路：音频类素材必须给前端「能不能直接放」的判据，
        #   不然前端只能瞎猜（media_url 为空 / 是照片 → 不能放）。
        _is_audio = c.clip_type.value in ("voice", "audio", "original")
        items.append({
            "clip_id": c.id,
            "clip_type": c.clip_type.value,
            # 2026-11-06 补（clip.text 从未写回）：语音类 clip 的 text 一直是空串，
            # 前端按 text 上屏的页面就永远空着。此处 text 对音频类回落到 transcript；
            # 照片/纯文字类不带转写，仍只给 c.text，避免串台。
            "text": (c.text or ((getattr(c, "transcript", "") or "") if _is_audio else "")),
            # 说话类的「说了什么」在这里：前端直接上屏，不用再调接口
            "transcript": (getattr(c, "transcript", "") or ""),
            "transcript_status": (getattr(c, "transcript_status", "") or ""),
            "media_url": media_url,
            # ★ 音频条专用：playable=true 才画播放条（有可放地址 + 是音频类）
            "playable": bool(media_url) and _is_audio,
            "media_duration": float(getattr(c, "media_duration", 0) or 0),
            "cover_url": c.cover_url or "",
            "caption": c.caption or "",
            "keep_original_voice": bool(c.keep_original_voice),
            "created_by": c.created_by or "",
            "provider_id": c.provider_id or "",
            "visibility": c.visibility.value,
            "source_type": c.source_type.value,
            "ref_from_id": c.ref_from_id or "",
            "ref_author_name": c.ref_author_name or "",
            "sort_order": c.sort_order,
            "created_at": c.created_at.isoformat() if c.created_at else "",
        })
    by_type = {}
    for it in items:
        by_type[it["clip_type"]] = by_type.get(it["clip_type"], 0) + 1

    return ok({
        "story_id": story_id,
        "count": len(items),
        "count_by_type": by_type,
        "clips": items,
    })


# ============================================================
# 五之二、handler：改一条素材的公开/私有（v3.0 §1.2 主动动作）
# ============================================================

def api_set_clip_visibility(
    db,
    *,
    clip_id: str,
    actor_id: str,
    visibility: str,
) -> dict:
    """
    提供人**主动**把一条素材设为公开或私有（v3.0：默认私有，公开要主动点一下）。
    只有**提供人本人**能改；改不了返回明确中文原因（不静默）。
    - visibility="public"  → 进公共池（故事的角色能看/引用/写）
    - visibility="private" → 收回，只自己可见
    """
    vis = str(visibility or "").strip().lower()
    if vis not in ("public", "private"):
        return fail("visibility 只能是 public（公开）或 private（私有）", "bad_visibility")

    clip = db.get(Clip, clip_id)
    if clip is None:
        return fail("找不到这条素材", "clip_not_found")

    provider = clip.provider_id or clip.created_by or ""
    if not actor_id or actor_id != provider:
        return fail("只有这条素材的提供人本人才能改公开/私有", "no_permission")

    from permissions import set_clip_visibility as _set_vis
    ok_set = _set_vis(db, clip_id=clip_id, actor_id=actor_id, visibility=vis)
    if not ok_set:
        return fail("设置未生效（可能你不是提供人）", "not_applied")

    return ok({
        "clip_id": clip_id,
        "visibility": vis,
    }, message="已设为公开" if vis == "public" else "已收回为私有")


# ============================================================
# 六、上传通道（占位：定义清楚，小龙虾照着接）
# ============================================================

def api_upload_url(*, actor_id: str = "", kind: str = "image", file_name: str,
                   file_size: int, mime: str = "") -> dict:
    """
    取一个上传地址。

    **2026-10-14 起**：本函数委托给 `storage_api.api_upload_url()`（对象存储通道
    已落地，见 `backend/storage_api.py`）。此处的保留只为兼容旧调用方/旧自测。

    前端约定：
      1. 调本接口拿 upload_url + key
      2. 按 method/headers 把字节传上去
      3. 调 `/api/echoes/storage/confirm` 登记（含公开/私有）

    actor_id 缺失 → 明确提示改调新路由（v3.0 §6.2.1 素材只由本人入库）。
    """
    # 细校验仍走本地校验（保持旧自测口径：非法文件在这里就被拒）
    passed, why = validate_image(file_name=file_name, file_size=file_size, mime=mime)
    if not passed:
        return fail(why, "invalid_image")

    if not str(actor_id or "").strip():
        return fail(
            "上传必须带 actor_id（素材只由本人入库，v3.0 §6.2.1）——"
            "请改调 /api/echoes/storage/upload_url",
            "missing_actor",
        )

    import storage_api
    return storage_api.api_upload_url(
        actor_id=actor_id, kind=kind, file_name=file_name,
        file_size=file_size, mime=mime,
    )


# ============================================================
# 七、自测 SQLite 建库（供 selftest / 本地跑用）
# ============================================================

def fresh_db():
    """建一个全新的内存/临时库会话（自测用）。"""
    init_db()
    return SessionLocal()
