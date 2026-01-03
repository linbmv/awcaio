#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
灵修书籍 TXT 转 JSON 工具

将本地 TXT 文件转换为标准 JSON 格式。

使用方法:
  python scripts/fetch-devotionals.py --book kuangye --input temp/kuangye.txt
  python scripts/fetch-devotionals.py --book hmgq --input temp/hmgq.txt -o static-data/hmgq-calendar.json
  python scripts/fetch-devotionals.py --list
"""

import json
import os
import re
import sys
import argparse
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional

SCRIPT_DIR = Path(__file__).parent
PROJECT_ROOT = SCRIPT_DIR.parent

BOOKS = {
    'kuangye': {
        'name': '旷野的筵席',
        'author': '倪柝声',
        'title': '弟兄',
        'emoji': '🌿',
        'suffix': '以上内容选自倪柝声弟兄的《旷野的筵席》，由泛亚基督徒聚会处中文读经组按日转载'
    },
    'hmgq': {
        'name': '荒漠甘泉',
        'author': '考门',
        'title': '姐妹',
        'emoji': '🏜️',
        'suffix': '以上内容选自考门姐妹的《荒漠甘泉》'
    },
    'mrlg': {
        'name': '每日灵粮',
        'author': '慕安德烈',
        'title': '弟兄',
        'emoji': '🌾',
        'suffix': '以上内容选自慕安德烈弟兄的《每日灵粮》'
    },
    'qcgl': {
        'name': '清晨甘露',
        'author': '司布真',
        'title': '弟兄',
        'emoji': '🌅',
        'suffix': '以上内容选自司布真弟兄的《清晨甘露》'
    },
    'shengtulili': {
        'name': '圣徒日历',
        'author': '倪柝声',
        'title': '弟兄',
        'emoji': '🌹',
        'suffix': '以上为倪柝声弟兄之信息选辑，由天粮书室出版，本网页按日转载。'
    }
}


def is_date_line(line: str) -> bool:
    """检测是否为日期行"""
    stripped = line.strip()
    chinese = r'^(一|二|三|四|五|六|七|八|九|十|十一|十二)月([一二三四五六七八九十廿卅]+)日$'
    arabic = r'^(\d{1,2})月(\d{1,2})日$'
    return bool(re.match(chinese, stripped)) or bool(re.match(arabic, stripped))


def parse_date(line: str) -> Optional[tuple]:
    """解析日期行，返回 (month, day)"""
    stripped = line.strip()

    # 阿拉伯数字
    m = re.match(r'^(\d{1,2})月(\d{1,2})日$', stripped)
    if m:
        return int(m.group(1)), int(m.group(2))

    # 中文数字
    month_map = {'一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6,
                 '七': 7, '八': 8, '九': 9, '十': 10, '十一': 11, '十二': 12}

    m = re.match(r'^(一|二|三|四|五|六|七|八|九|十|十一|十二)月(.+)日$', stripped)
    if m:
        month = month_map.get(m.group(1), 0)
        day_str = m.group(2)
        day = chinese_to_int(day_str)
        if month and day:
            return month, day

    return None


def chinese_to_int(s: str) -> int:
    """中文数字转整数"""
    num_map = {'一': 1, '二': 2, '三': 3, '四': 4, '五': 5,
               '六': 6, '七': 7, '八': 8, '九': 9, '十': 10,
               '廿': 20, '卅': 30}

    if s == '十':
        return 10
    if s.startswith('二十'):
        return 20 + num_map.get(s[2:], 0) if len(s) > 2 else 20
    if s.startswith('三十'):
        return 30 + num_map.get(s[2:], 0) if len(s) > 2 else 30
    if s.startswith('十'):
        return 10 + num_map.get(s[1:], 0)
    if s.startswith('廿'):
        return 20 + num_map.get(s[1:], 0) if len(s) > 1 else 20
    if s.startswith('卅'):
        return 30 + num_map.get(s[1:], 0) if len(s) > 1 else 30
    return num_map.get(s, 0)


def convert_txt_to_json(input_path: str, output_path: str, book_key: str) -> int:
    """将 TXT 文件转换为 JSON"""
    if book_key not in BOOKS:
        print(f"[ERROR] Unknown book: {book_key}")
        return 0

    config = BOOKS[book_key]
    year = datetime.now().year
    now = datetime.now().isoformat()

    with open(input_path, 'r', encoding='utf-8') as f:
        lines = f.readlines()

    entries = []
    current_date = None
    current_body = []

    for line in lines:
        if is_date_line(line):
            # 保存上一个条目
            if current_date and current_body:
                month, day = current_date
                body = '\n'.join(current_body).strip()
                if body:
                    entries.append(make_entry(config, year, month, day, body, now))

            # 开始新条目
            current_date = parse_date(line)
            current_body = []
        elif current_date:
            current_body.append(line.rstrip())

    # 保存最后一个条目
    if current_date and current_body:
        month, day = current_date
        body = '\n'.join(current_body).strip()
        if body:
            entries.append(make_entry(config, year, month, day, body, now))

    # 按日期排序
    entries.sort(key=lambda x: (x['month'], x['day']))

    # 输出
    output = {
        'data': entries,
        'total_count': len(entries),
        'book': config['name'],
        'author': config['author'],
        'generated_at': now
    }

    os.makedirs(os.path.dirname(output_path) or '.', exist_ok=True)
    with open(output_path, 'w', encoding='utf-8') as f:
        json.dump(output, f, ensure_ascii=False, indent=2)

    print(f"[OK] Converted: {len(entries)} entries -> {output_path}")
    return len(entries)


def make_entry(config: Dict, year: int, month: int, day: int, body: str, now: str) -> Dict:
    """创建条目"""
    emoji = config['emoji']
    name = config['name']
    suffix = config['suffix']

    # 经文和正文之间加空行
    lines = body.split('\n')
    if len(lines) >= 2:
        body = lines[0] + '\n\n' + '\n'.join(lines[1:])

    content = f"{emoji}{name} {month}.{day}{emoji}\n\n{body}\n\n{suffix}"

    return {
        'id': f'{month}-{day}',
        'date': f'{year}-{month:02d}-{day:02d}',
        'year': year,
        'month': month,
        'day': day,
        'content': content,
        'source': name,
        'author': config['author'],
        'created_at': now,
        'updated_at': now
    }


def main():
    parser = argparse.ArgumentParser(description='灵修书籍 TXT 转 JSON 工具')
    parser.add_argument('--book', '-b', choices=list(BOOKS.keys()), help='书籍类型')
    parser.add_argument('--input', '-i', help='输入 TXT 文件路径')
    parser.add_argument('--output', '-o', help='输出 JSON 文件路径')
    parser.add_argument('--list', '-l', action='store_true', help='列出支持的书籍')

    args = parser.parse_args()

    if args.list:
        print("支持的书籍:")
        for key, cfg in BOOKS.items():
            print(f"  {key}: 《{cfg['name']}》- {cfg['author']}{cfg['title']}")
        return

    if not args.book or not args.input:
        parser.print_help()
        return

    if not os.path.exists(args.input):
        print(f"[ERROR] File not found: {args.input}")
        sys.exit(1)

    output = args.output or str(PROJECT_ROOT / 'static-data' / f'{args.book}-calendar.json')
    convert_txt_to_json(args.input, output, args.book)


if __name__ == '__main__':
    main()
