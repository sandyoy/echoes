# -*- coding: utf-8 -*-
import re, csv, sys
sys.path.insert(0, '/home/ubuntu/temp')
from q48 import doc30, pat30, Q31, CAT31, BASE

# ---- 从 v0.2 的 18 问里取医生端“分类”与患者端把 Q31-48 与医生端同号同题对齐 ----
def clean_answer(s):
    s = s.strip()
    return s

# 补录：v0.2 文件里的原文（以 v0.2 md 为唯一事实源，避免手抄漂移）
V02D = open(BASE + '儿童认知训练基础知识问答库_医生端_50问对齐样_v0.2_20261204.md', encoding='utf-8').read()
V02P = open(BASE + '儿童认知训练基础知识问答库_患者端_50问对齐样_v0.2_20261204.md', encoding='utf-8').read()

def split_doc(t):
    idx = [(m.start(), int(m.group(1))) for m in re.finditer(r'\*\*(\d+)[\.．]', t)]
    out = {}
    for i, (s, n) in enumerate(idx):
        e = idx[i+1][0] if i+1 < len(idx) else len(t)
        if 31 <= n <= 48:
            out[n] = t[s:e].strip()
    return out

def split_pat(t):
    idx = [(m.start(), int(m.group(1))) for m in re.finditer(r'\*\*Q(\d+)　', t)]
    out = {}
    for i, (s, n) in enumerate(idx):
        e = idx[i+1][0] if i+1 < len(idx) else len(t)
        if 31 <= n <= 48:
            out[n] = t[s:e].strip()
    return out

d2, p2 = split_doc(V02D), split_pat(V02P)
assert len(d2) == 18 and len(p2) == 18, (len(d2), len(p2))

def field(block, name):
    # 单行字段：从“name：”取到这一行结束（含本行内的 ** 强调）
    m = re.search(r'(?m)^[　\s]*' + re.escape(name) + r'((?:[：:]\s*)?.*)$', block)
    return (m.group(1).strip().lstrip('：:').strip()) if m else ''

rows_doc, rows_pat = [], []
n_to_cat = {**{i:1 for i in range(1,5)}, **{i:2 for i in range(5,9)}, **{i:3 for i in range(9,14)},
            **{i:4 for i in range(14,21)}, **{i:5 for i in range(21,25)}, **{i:6 for i in range(25,28)},
            **{i:7 for i in range(28,31)}}
for n in range(1, 31):
    b = doc30[n]
    title = re.match(r'\*\*\d+[\.．]\s*(.+?)\*\*', b).group(1).strip()
    ans = field(b, '参考答案')
    out = field(b, '<出处>') or field(b, '出处')
    sup = field(b, '专业补强')
    cat = {'1':'资质与站位','2':'认识与适用人群','3':'评估与筛查','4':'训练执行与家庭配合',
           '5':'费用与服务边界','6':'常见误区','7':'科室侧操作'}[str(n_to_cat[n])]
    rows_doc.append([n, cat, title, ans, out, sup])
    pb = pat30[n]
    pttl = re.match(r'\*\*Q\d+　(.+?)\*\*', pb).group(1).strip()
    pa = field(pb, '答')
    pt = re.search(r'\*通俗地讲：(.+?)\*', pb, re.S)
    pt = pt.group(1).strip() if pt else ''
    pcat = cat  # 同号同题同分类
    rows_pat.append([n, pcat, pttl, pa, pt])

for n in range(31, 49):
    b = d2[n]
    title = re.match(r'\*\*\d+[\.．]\s*(.+?)\*\*', b).group(1).strip()
    ans = field(b, '参考答案')
    out = field(b, '<出处>') or field(b, '出处')
    sup = field(b, '专业补强')
    rows_doc.append([n, CAT31[n], title, ans, out, sup])
    pb = p2[n]
    pttl = re.match(r'\*\*Q\d+　(.+?)\*\*', pb).group(1).strip()
    pa = field(pb, '答')
    pt = re.search(r'\*通俗地讲：(.+?)\*', pb, re.S)
    rows_pat.append([n, CAT31[n], pttl, pa, pt.group(1).strip() if pt else ''])

def w(path, header, rows):
    with open(path, 'w', encoding='utf-8-sig', newline='') as f:
        c = csv.writer(f)
        c.writerow(header)
        for r in rows:
            c.writerow([str(x).replace('\n', ' ').strip() for x in r])
    print('写出', path, len(rows), '行')

w(BASE + '儿童认知训练基础知识问答库_医生端_全量48问_v1.0_20261204.csv',
  ['序号','分类','标准问题','参考答案','出处','专业补强 / 使用提示'], rows_doc)
w(BASE + '儿童认知训练基础知识问答库_患者端_全量48问_v1.0_20261204.csv',
  ['序号','分类','标准问题','答','通俗地讲'], rows_pat)

import json
json.dump({'doc': rows_doc, 'pat': rows_pat}, open('/home/ubuntu/temp/q48_rows.json','w'), ensure_ascii=False)
