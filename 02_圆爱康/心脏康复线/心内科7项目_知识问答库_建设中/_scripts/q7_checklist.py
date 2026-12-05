"""从统一源表生成「需科室核数值清单」（只给医生打勾用，不给长解释）
输出：需科室核数值清单_心内科7项目_20261205.md + .csv
"""
import csv
import os

BASE = "/home/ubuntu/echoes/02_圆爱康/心脏康复线/心内科7项目_知识问答库_建设中"
SRC = os.path.join(BASE, "心内科7项目问答_统一源表_v0.1_20261205.csv")

ORDER = [
    "1.冠状动脉粥样硬化",
    "2.心律失常",
    "3.心功能不全",
    "4.高血压",
    "5.冠心病",
    "6.心肌炎",
    "7.介入治疗的辅助治疗",
    "8.高血脂",
]


def short(s, n=90):
    s = s.replace("\n", " ").strip()
    return s if len(s) <= n else s[: n - 1] + "…"


def main():
    rows = list(csv.DictReader(open(SRC, encoding="utf-8-sig")))
    need = [r for r in rows if "含数值需核" in r["体检标记"]]
    need.sort(key=lambda r: (ORDER.index(r["项目"].strip()), int(r["序号"])))
    out_csv = os.path.join(BASE, "需科室核数值清单_心内科7项目_20261205.csv")
    with open(out_csv, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f)
        w.writerow(["项目", "序号", "问题", "原答案（摘）", "请核/改", "科室签"])
        for r in need:
            w.writerow(
                [
                    r["项目"],
                    r["序号"],
                    r["问题"],
                    short(r["参考答案"], 200),
                    "",
                    "",
                ]
            )

    lines = [
        "# 需科室核数值清单 · 心内科 7 项目（含冠心病）",
        "",
        "日期：2026-12-05　　共 **%d** 条" % len(need),
        "配套：`心内科7项目问答_统一源表_v0.1_20261205.csv`",
        "",
        "> **怎么用**：不用看解释。只看「原答案记得对不对、数是不是这么定」，",
        "> 对就在「请核」栏打 ✓，不对就直接把数写在旁边、签个字。",
        "> 只核到数值/时限/频次，其他内容不用管。",
        "",
        "---",
    ]
    from collections import Counter

    cnt = Counter(r["项目"].strip() for r in need)
    lines.append("## 一、各项目条数")
    lines.append("")
    lines.append("| 项目 | 需核条数 |")
    lines.append("|---|---|")
    for k in ORDER:
        if cnt.get(k):
            lines.append("| %s | %d |" % (k, cnt[k]))
    lines.append("| **合计** | **%d** |" % len(need))
    lines.append("")
    lines.append("---")
    for k in ORDER:
        sub = [r for r in need if r["项目"].strip() == k]
        if not sub:
            continue
        lines.append("## %s（%d 条）" % (k, len(sub)))
        lines.append("")
        lines.append("| 题号 | 问题 | 原答案（摘） | 请核 ✓／改后数 | 签字 |")
        lines.append("|---|---|---|---|---|")
        for r in sub:
            q = short(r["问题"], 34).replace("|", "／")
            a = short(r["参考答案"], 60).replace("|", "／")
            lines.append("| %s | %s | %s |  |  |" % (r["序号"], q, a))
        lines.append("")
    md_path = os.path.join(BASE, "需科室核数值清单_心内科7项目_20261205.md")
    open(md_path, "w", encoding="utf-8").write("\n".join(lines) + "\n")
    print("need:", len(need))
    print(dict(cnt))
    print(md_path)
    print(out_csv)


if __name__ == "__main__":
    main()
