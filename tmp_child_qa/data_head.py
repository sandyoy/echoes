# -*- coding: utf-8 -*-
"""儿童认知训练知识问答库 — 全量 90 问数据源
前 30 问 = v0.1 对齐样原文（一字不改，脚本从 md 解析注入）
后 60 问 = 本轮扩写（逐条按自有资料，标出处）
每条：n / cat / title / ans / pro / src / [pat_ans / pat_talk 供患者端]
"""
import re, os

BASE = '/home/ubuntu/echoes/02_圆爱康/儿童心理线/儿童认知训练项目/知识问答库/'
DOC30 = BASE + '儿童认知训练基础知识问答库_医生端_30问对齐样_v0.1_20261124.md'
PAT30 = BASE + '儿童认知训练基础知识问答库_患者端_30问对齐样_v0.1_20261124.md'


def _parse_doc(path):
    s = open(path, encoding='utf-8').read()
    parts = re.split(r'\n\*\*(\d+)\.\s', s)
    out = {}
    for i in range(1, len(parts), 2):
        out[int(parts[i])] = parts[i + 1]
    return out


def _parse_pat(path):
    s = open(path, encoding='utf-8').read()
    parts = re.split(r'\n\*\*Q(\d+)　', s)
    out = {}
    for i in range(1, len(parts), 2):
        out[int(parts[i])] = parts[i + 1]
    return out


doc30 = _parse_doc(DOC30)
pat30 = _parse_pat(PAT30)


def _extract_doc(body):
    lines = body.split('\n')
    title = lines[0].rstrip('*').strip()
    m_ans = re.search(r'参考答案：(.+)', body)
    m_src = re.search(r'<出处>(.+)', body)
    m_pro = re.search(r'专业补强：([\s\S]+?)(?=\n\s*<出处>|\Z)', body)
    return dict(title=title,
                ans=m_ans.group(1).strip() if m_ans else '',
                pro=m_pro.group(1).strip() if m_pro else '',
                src=m_src.group(1).strip() if m_src else '')


def _extract_pat(body):
    lines = body.split('\n')
    title = lines[0].strip()
    m_ans = re.search(r'答：(.+)', body)
    m_talk = re.search(r'\*通俗地讲：([\s\S]+?)\*', body)
    return dict(title=title,
                ans=m_ans.group(1).strip() if m_ans else '',
                talk=m_talk.group(1).strip() if m_talk else '')


# ===== 前 30 问（对齐样原文，一字不改）=====
CAT30 = {1: '资质与站位（4 问）', 2: '认识与适用人群（4 问）', 3: '评估与筛查（5 问）',
         4: '训练执行与家庭配合（7 问）', 5: '费用与服务边界（4 问）',
         6: '常见误区（3 问）', 7: '科室侧操作（3 问）'}
_cat_of = {}
for n in range(1, 5): _cat_of[n] = 1
for n in range(5, 9): _cat_of[n] = 2
for n in range(9, 14): _cat_of[n] = 3
for n in range(14, 21): _cat_of[n] = 4
for n in range(21, 25): _cat_of[n] = 5
for n in range(25, 28): _cat_of[n] = 6
for n in range(28, 31): _cat_of[n] = 7

QA = []
for n in range(1, 31):
    d = _extract_doc(doc30[n])
    p = _extract_pat(pat30[n])
    QA.append(dict(n=n, cat=_cat_of[n], title=d['title'], ans=d['ans'],
                   pro=d['pro'], src=d['src'],
                   pat_ans=p['ans'] or d['ans'], pat_talk=p['talk'], new=False))
