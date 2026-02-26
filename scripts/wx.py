import pyperclip
import pyautogui
import time
import json
from datetime import datetime, timezone, timedelta
from pathlib import Path

SCRIPT_DIR = Path(__file__).parent
BEIJING_TZ = timezone(timedelta(hours=8))


def load_local_json(filename):
    path = SCRIPT_DIR / filename
    if not path.exists():
        print(f"File not found: {path}")
        return None

    raw = path.read_bytes()
    if raw.startswith(b'\xff\xfe'):
        text = raw.decode('utf-16-le')
    elif raw.startswith(b'\xfe\xff'):
        text = raw.decode('utf-16-be')
    elif raw.startswith(b'\xef\xbb\xbf'):
        text = raw[3:].decode('utf-8')
    else:
        text = raw.decode('utf-8')
    return json.loads(text.lstrip('\ufeff'))


def get_today_from_json(filename, year_placeholder=False):
    data = load_local_json(filename)
    if not data:
        return None

    try:
        entries = data.get('data', []) if isinstance(data, dict) else data

        now = datetime.now(BEIJING_TZ)
        month, day = now.month, now.day
        target_ids = [f'{month}-{day}', f'{month:02d}-{day:02d}']

        for e in entries:
            if e.get('id') in target_ids or e.get('date') in target_ids:
                text = e.get('content', '')
                if year_placeholder and '{YEAR}' in text:
                    text = text.replace('{YEAR}', str(now.year))
                return text

        print(f"No entry for {month}-{day} in {filename}")
    except Exception as e:
        print(f"Error parsing {filename}: {e}")
    return None


def paste_to_wechat(content):
    pyperclip.copy(content)
    time.sleep(0.5)
    pyautogui.hotkey('ctrl', 'v')
    time.sleep(0.5)
    pyautogui.press('enter')
    time.sleep(1)


def main():
    # 打开微信
    pyautogui.hotkey('ctrl', 'alt', 'w')
    time.sleep(2)

    # 搜索并打开聊天
    pyautogui.hotkey('ctrl', 'f')
    time.sleep(0.5)
    pyautogui.write('xbs')
    time.sleep(0.5)
    pyautogui.press('enter')
    time.sleep(1)

    # 获取并粘贴读经计划 (从本地 reading_plans.json)
    bible_content = get_today_from_json('reading_plans.json', year_placeholder=True)
    if bible_content:
        paste_to_wechat(bible_content)

    # 获取并粘贴属灵日历 (从本地 kuangye-calendar.json)
    calendar_content = get_today_from_json('kuangye-calendar.json')
    if calendar_content:
        paste_to_wechat(calendar_content)

    # 关闭微信
    time.sleep(2)
    pyautogui.hotkey('ctrl', 'alt', 'w')


if __name__ == "__main__":
    main()
