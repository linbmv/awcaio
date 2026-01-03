# -*- coding: utf-8 -*-
import json
import os
import re
import random
from datetime import datetime

MONTH_MAP = {'一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6,
             '七': 7, '八': 8, '九': 9, '十': 10, '十一': 11, '十二': 12}

DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

def chinese_num_to_int(s):
    num_map = {'一': 1, '二': 2, '三': 3, '四': 4, '五': 5,
               '六': 6, '七': 7, '八': 8, '九': 9, '十': 10}
    if s == '十':
        return 10
    if s.startswith('二十'):
        return 20 + num_map.get(s[2:], 0) if len(s) > 2 else 20
    if s.startswith('三十'):
        return 30 + num_map.get(s[2:], 0) if len(s) > 2 else 30
    if s.startswith('十'):
        return 10 + num_map.get(s[1:], 0)
    if '十' in s:
        parts = s.split('十')
        return num_map.get(parts[0], 1) * 10 + num_map.get(parts[1], 0)
    return num_map.get(s, 0)

def is_date_line(line):
    stripped = line.strip()
    chinese_pattern = r'^(一|二|三|四|五|六|七|八|九|十|十一|十二)月([一二三四五六七八九十廿卅]+)日$'
    arabic_pattern = r'^(\d{1,2})月(\d{1,2})日$'
    return bool(re.match(chinese_pattern, stripped)) or bool(re.match(arabic_pattern, stripped))

def format_body_with_newline(body_text):
    """在经文和正文之间添加空行"""
    lines = body_text.split('\n')
    if len(lines) >= 2:
        # 第一行是经文，后面是正文，在它们之间加空行
        return lines[0] + '\n\n' + '\n'.join(lines[1:])
    return body_text

def day_of_year_to_month_day(day_num):
    """将第N天转换为(月, 日)"""
    remaining = day_num
    for month_idx, days in enumerate(DAYS_IN_MONTH):
        if remaining <= days:
            return month_idx + 1, remaining
        remaining -= days
    return 12, 31

def convert_kuangye(input_path, output_path):
    with open(input_path, 'r', encoding='utf-8') as f:
        lines = f.readlines()

    # 第一步：提取所有正文内容
    all_bodies = []
    current_body = []
    in_entry = False

    for line in lines:
        stripped = line.strip()
        if is_date_line(stripped):
            if in_entry and current_body:
                body_text = '\n'.join(current_body).strip()
                if body_text:
                    all_bodies.append(format_body_with_newline(body_text))
            current_body = []
            in_entry = True
        elif in_entry:
            current_body.append(line.rstrip())

    # 保存最后一个
    if in_entry and current_body:
        body_text = '\n'.join(current_body).strip()
        if body_text:
            all_bodies.append(format_body_with_newline(body_text))

    # 第二步：随机打乱顺序
    random.shuffle(all_bodies)

    # 第三步：按1-365天顺序分配日期
    year = datetime.now().year
    now = datetime.now().isoformat()
    entries = []

    for day_num, body in enumerate(all_bodies, 1):
        month, day = day_of_year_to_month_day(day_num)
        formatted = f"🌿旷野的筵席 {month}.{day}🌿\n\n{body}\n\n以上内容选自倪柝声弟兄的《旷野的筵席》，由泛亚基督徒聚会处中文读经组按日转载"
        entries.append({
            'id': f"{month}-{day}",
            'date': f"{year}-{month:02d}-{day:02d}",
            'year': year,
            'month': month,
            'day': day,
            'content': formatted,
            'source': '旷野的筵席',
            'author': '倪柝声',
            'created_at': now,
            'updated_at': now
        })

    output = {
        'data': entries,
        'total_count': len(entries),
        'book': '旷野的筵席',
        'author': '倪柝声',
        'generated_at': now
    }

    os.makedirs(os.path.dirname(output_path) or '.', exist_ok=True)
    with open(output_path, 'w', encoding='utf-8') as f:
        json.dump(output, f, ensure_ascii=False, indent=2)

    print(f"Converted: {len(entries)} entries -> {output_path}")

if __name__ == '__main__':
    import sys
    if len(sys.argv) >= 3:
        convert_kuangye(sys.argv[1], sys.argv[2])
    else:
        convert_kuangye('temp/kuangye-raw.txt', 'temp/kuangye-calendar.json')
