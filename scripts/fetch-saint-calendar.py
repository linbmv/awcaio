"""
GitHub Actions 每日任务脚本
从 academyofchrist.net 抓取圣徒日历，逐日增量保存到 Gist（第五本属灵书籍）
"""
import asyncio
import json
import os
import re
from datetime import datetime

import pytz
import requests
from playwright.async_api import async_playwright

GIST_ID = os.environ.get('GIST_ID', '8adb195011a6422d4ee40f773f32a8fa')
BEIJING_TZ = pytz.timezone('Asia/Shanghai')


async def scrape_daily_word():
    now = datetime.now(BEIJING_TZ)
    month, day = now.month, now.day

    for attempt in range(5):
        browser = None
        try:
            print(f"[Scrape] Attempt {attempt + 1}/5...")
            async with async_playwright() as p:
                browser = await p.chromium.launch(headless=True)
                context = await browser.new_context(
                    user_agent='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                    viewport={'width': 1280, 'height': 800},
                    locale='zh-CN'
                )
                page = await context.new_page()
                await page.goto(
                    'https://www.academyofchrist.net/dailyword/index.php?lang2=sc',
                    timeout=60000, wait_until='networkidle'
                )
                await page.wait_for_selector('#dailywordMain', timeout=30000)

                title = await page.eval_on_selector('#dailywordVerse', 'el => el.innerText.trim()')
                content = await page.eval_on_selector('#dailywordMain', 'el => el.innerText.trim()')
                try:
                    note = await page.eval_on_selector('#dailywordNote', 'el => el.innerText.trim()')
                except:
                    note = ''

                await browser.close()

                if not title and not content:
                    continue

                title = re.sub(r'\s*\d{4}年\d{1,2}月\d{1,2}日$', '', title)
                title = re.sub(r'^[「"]', '', title)
                title = re.sub(r'[」"]$', '', title)

                date_str = f"{month:02d}.{day:02d}"
                note_part = f"\n\n{note}" if note else ""
                full = f"🌹圣徒日历 {date_str}🌹\n\n{title}\n\n{content}{note_part}"

                print(f"[Scrape] OK: {len(full)} chars")
                return full, month, day

        except Exception as e:
            print(f"[Scrape] Failed: {e}")
            if browser:
                try:
                    await browser.close()
                except:
                    pass
            await asyncio.sleep(3 * (attempt + 1))

    print("[Scrape] Max retries reached")
    return None, month, day


def fetch_existing_calendar():
    token = os.environ.get('GITHUB_TOKEN')
    if not token:
        return {"data": [], "book": "圣徒日历", "author": "倪柝声", "note": "每日自动从网络抓取累积"}

    url = f"https://api.github.com/gists/{GIST_ID}"
    headers = {"Authorization": f"token {token}", "Accept": "application/vnd.github.v3+json"}

    try:
        resp = requests.get(url, headers=headers, timeout=30)
        if resp.status_code == 200:
            gist = resp.json()
            if 'shengtulili_calendar.json' in gist['files']:
                return json.loads(gist['files']['shengtulili_calendar.json']['content'])
    except Exception as e:
        print(f"[Gist] Fetch failed: {e}")

    return {"data": [], "book": "圣徒日历", "author": "倪柝声", "note": "每日自动从网络抓取累积"}


def upload_to_gist(calendar, daily_word):
    token = os.environ.get('GITHUB_TOKEN')
    if not token:
        print("[Gist] Missing GITHUB_TOKEN")
        return False

    url = f"https://api.github.com/gists/{GIST_ID}"
    headers = {"Authorization": f"token {token}", "Accept": "application/vnd.github.v3+json"}

    files = {
        'shengtulili_calendar.json': {'content': json.dumps(calendar, ensure_ascii=False, indent=2)},
        'daily_word.txt': {'content': daily_word}
    }

    try:
        resp = requests.patch(url, json={'files': files}, headers=headers, timeout=60)
        if resp.status_code == 200:
            print(f"[Gist] Upload OK: {len(calendar.get('data', []))} entries")
            return True
        print(f"[Gist] Upload failed: {resp.status_code}")
    except Exception as e:
        print(f"[Gist] Error: {e}")
    return False


async def main():
    now = datetime.now(BEIJING_TZ)

    scraped, month, day = await scrape_daily_word()
    if not scraped:
        print("[Error] Failed to scrape daily word")
        exit(1)

    calendar = fetch_existing_calendar()
    entry_id = f"{month}-{day}"

    new_entry = {
        "id": entry_id,
        "date": f"{now.year}-{month:02d}-{day:02d}",
        "year": now.year,
        "month": month,
        "day": day,
        "content": scraped,
        "source": "academyofchrist.net",
        "created_at": now.isoformat(),
        "updated_at": now.isoformat()
    }

    entries = calendar.get('data', [])
    updated = False
    for i, e in enumerate(entries):
        if e.get('id') == entry_id:
            entries[i] = new_entry
            updated = True
            break
    if not updated:
        entries.append(new_entry)
        entries.sort(key=lambda x: (x.get('month', 0), x.get('day', 0)))

    calendar['data'] = entries
    calendar['generated_at'] = now.isoformat()
    calendar['total_count'] = len(entries)

    print(f"[Calendar] Total: {len(entries)} entries")

    if not upload_to_gist(calendar, scraped):
        exit(1)


if __name__ == "__main__":
    asyncio.run(main())
