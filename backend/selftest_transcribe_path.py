"""回归自测：补转写必须能从 clip.media_url 反解本地文件（12-04 修的断链）。

病根：前端按约定不传 audio_path（utils/api.js「本机路径→前端不许传」），
      后端 api_transcribe_clip 原先只用入参 audio_path → 真机补转写 100% 回
      「原声文件不在本机，转写稍后由后台补」。此脚本锁死该行为。

跑法：cd backend && python3.12 selftest_transcribe_path.py
"""
import os
import sys
import tempfile
import uuid

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import collect_av as av
import models
from models import Base, Clip, ClipType, Story, Visibility
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

ROOT = tempfile.mkdtemp(prefix="echoes_media_")
os.makedirs(os.path.join(ROOT, "clips", "u_t", "audio"), exist_ok=True)
MEDIA = "/media"
fake_mp3 = os.path.join(ROOT, "clips", "u_t", "audio", "a.mp3")
with open(fake_mp3, "wb") as f:
    f.write(b"\xff\xfb" + b"\x00" * 64)

engine = create_engine("sqlite:///:memory:")
Base.metadata.create_all(engine)
db = sessionmaker(bind=engine)()

passed = failed = 0


def chk(name, cond):
    global passed, failed
    if cond:
        passed += 1
        print("  PASS ", name)
    else:
        failed += 1
        print("  FAIL ", name)


# ---- 1) 反解：正常 media_url ----
os.environ["ECHOES_LOCAL_ROOT"] = ROOT
url = MEDIA + "/clips/u_t/audio/a.mp3"
got = av._local_path_from_media_url(url)
chk("media_url → 本地绝对路径", got == os.path.abspath(fake_mp3))

# ---- 2) 反解：绝对 URL 也要能解 ----
chk("https 绝对 URL → 本地路径",
    av._local_path_from_media_url("https://yuanaikang.cn" + url) == os.path.abspath(fake_mp3))

# ---- 3) 反解：逃逸/非法一律空串 ----
chk("/media/../../etc/passwd 被挡", av._local_path_from_media_url("/media/../../etc/passwd") == "")
chk("/etc/passwd 被挡", av._local_path_from_media_url("/etc/passwd") == "")
chk("空串 → 空串", av._local_path_from_media_url("") == "")
chk("文件不存在 → 空串", av._local_path_from_media_url(MEDIA + "/clips/u_t/audio/none.mp3") == "")

# ---- 4) handler 级：只给 clip_id，不传 audio_path，必须不报「不在本机」 ----
sid = "s_" + uuid.uuid4().hex[:8]
db.add(Story(id=sid, owner_id="u_t", title="t"))
db.add(Clip(id="c_t", story_id=sid, created_by="u_t", provider_id="u_t",
            clip_type=ClipType.AUDIO, transcript="", media_url=url,
            keep_original_voice=True, visibility=Visibility.PUBLIC, sort_order=0))
db.commit()

# 用假 ASR 顶掉真实腾讯云，验证「路径确实被找到并送进了 ASR」
calls = {}


def fake_recognize(path):
    calls["path"] = path
    return '{"text":"测试文字"}'


av._asr = type("FakeASR", (), {"recognize": staticmethod(fake_recognize)})
r = av.api_transcribe_clip(db, clip_id="c_t", owner_id="u_t", viewer_id="u_t", audio_path="")
chk("handler ok=True", r.get("ok") is True)
chk("handler 文字已补", (r.get("data") or {}).get("transcript") == "测试文字")
chk("ASR 真收到本地路径", calls.get("path") == os.path.abspath(fake_mp3))
chk("落库 transcript 同步", (db.get(Clip, "c_t").transcript or "") == "测试文字")

print(f"\n结果：{passed} 通过 / {failed} 失败")
sys.exit(0 if failed == 0 else 1)
