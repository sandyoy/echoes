"""心内科 7 个剩余项目 → 统一源表 + 体检报告（不写正文，先体检）

用途：心脏康复样板里的「同表另外 7 个项目」按卡片 II 原方法做成问答库。
本脚本只做两件事：
  1) 把 7 张工作表抽成统一源表 CSV（保留原文，不改一字）
  2) 对每条答案做体检分档（可直接用 / 需通俗化 / 需医生补 / 一律转医生 / 含数值需核）
正文（患者端/医生端）在体检结果经科长口径确认后再出，不先编。
"""
import csv
import os
import re

import openpyxl

XLSX = (
    "/home/ubuntu/echoes/06_资料库/medical/01_圆爱康产品资料/产品资料/居家康复/"
    "知识库/居家项目知识库/心内科8个项目-问答"
    "（心律失常+心功能不全+冠状动脉粥样硬化+高血压+冠心病+心肌炎+介入治疗的辅助治疗+高血脂）(1).xlsx"
)
OUT = "/home/ubuntu/echoes/02_圆爱康/心脏康复线/心内科7项目_知识问答库_建设中"

SHEETS = [
    "1.冠状动脉粥样硬化",
    "2.心律失常",
    "3.心功能不全",
    "4.高血压",
    "5.冠心病",
    "6.心肌炎",
    "7.介入治疗的辅助治疗 ",
    "8.高血脂",
]

# 一律转医生：处方剂量/停药/术式/急救处置
RE_DOCTOR = re.compile(
    r"(停药|减药|加量|加药|换药|吃什么药|吃什么.*药|如何用药|服药|剂量|术式|搭桥|支架|哪个更好|"
    r"能不能停|自己停|自行停|急救|抢救|发作时|突然|猝死|复律|除颤|起搏器|手术)"
)
# 含具体数值：需与医院口径核对
RE_NUM = re.compile(
    r"(\d+\s*(mg|毫克|g|克|mmHg|次|分钟|小时|天|周|个月|年|ml|毫升|%|步)|"
    r"控制在|低于|高于|不超过|至少|以上|以内)"
)
# 短答：答案不足 45 字，需补「通俗地讲」
SHORT = 45


def norm(v):
    return "" if v is None else str(v).strip()


def main():
    wb = openpyxl.load_workbook(XLSX, read_only=True, data_only=True)
    os.makedirs(OUT, exist_ok=True)
    rows_all = []
    stats = []
    for sheet in SHEETS:
        ws = wb[sheet]
        n = 0
        for row in ws.iter_rows(min_row=2, values_only=True):
            q = norm(row[1]) if len(row) > 1 else ""
            if not q:
                continue
            n += 1
            a = norm(row[4]) if len(row) > 4 else ""
            alt = norm(row[2]) if len(row) > 2 else ""
            kw = norm(row[3]) if len(row) > 3 else ""
            a_body = a[2:] if a.startswith("答：") else a
            flags = []
            if len(a_body) < SHORT:
                flags.append("短答→需通俗化")
            if RE_DOCTOR.search(q) or "一律转医生" in a:
                flags.append("一律转医生")
            if RE_NUM.search(a_body):
                flags.append("含数值需核")
            if not a_body:
                flags.append("答案空")
            rows_all.append(
                {
                    "项目": sheet.strip(),
                    "序号": n,
                    "问题": q,
                    "相似问法": alt,
                    "关键词": kw,
                    "参考答案": a_body,
                    "体检标记": "；".join(flags) if flags else "原文可直接用",
                    "需专业补强留空": "",
                }
            )
        stats.append((sheet.strip(), n))

    csv_path = os.path.join(OUT, "心内科7项目问答_统一源表_v0.1_20261205.csv")
    with open(csv_path, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=list(rows_all[0].keys()))
        w.writeheader()
        w.writerows(rows_all)

    # 分档统计
    from collections import Counter

    c = Counter()
    per = {}
    for r in rows_all:
        f = r["体检标记"]
        per.setdefault(r["项目"], Counter())
        if f == "原文可直接用":
            c["原文可直接用"] += 1
            per[r["项目"]]["原文可直接用"] += 1
        for k in ("短答→需通俗化", "一律转医生", "含数值需核"):
            if k in f:
                c[k] += 1
                per[r["项目"]][k] += 1
    print("总条数", len(rows_all))
    for s, n in stats:
        print(s, n)
    print(dict(c))
    for k, v in per.items():
        print(k, dict(v))
    print("out:", csv_path)


if __name__ == "__main__":
    main()
