"""
圣徒日历和读经计划获取脚本 - 用于 GitHub Actions
圣徒日历：从 academyofchrist.net 抓取
读经计划：从本地 data/reading-plans.json 读取
"""
import asyncio
import re
import json
from playwright.async_api import async_playwright
import requests
import os
from datetime import datetime
import pytz


def strip_title_only(txt):
    """清理文本：仅移除重复的标题"""
    if not txt:
        return ''
    title_pattern = r'^[🌹✿]圣徒日历 \d{1,2}\.\d{1,2}[🌹✿]\s*'
    txt = re.sub(title_pattern, '', txt).strip()
    return txt


async def get_daily_word():
    """
    从基督学院网站获取圣徒日历
    逻辑完全参照 backend/scraper.js 的 getSaintCalendarFromWebsite
    """
    beijing_tz = pytz.timezone('Asia/Shanghai')
    current_date = datetime.now(beijing_tz)
    month = current_date.month
    day = current_date.day

    max_attempts = 10

    for attempt in range(max_attempts):
        browser = None
        try:
            print(f"Attempting to fetch saint calendar (Attempt {attempt + 1}/{max_attempts})")

            async with async_playwright() as p:
                browser = await p.chromium.launch(headless=True)
                context = await browser.new_context(
                    user_agent='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                    viewport={'width': 1280, 'height': 800},
                    locale='zh-CN'
                )
                page = await context.new_page()

                url = 'https://www.academyofchrist.net/dailyword/index.php?lang2=sc'
                await page.goto(url, timeout=60000, wait_until='networkidle')
                await page.wait_for_selector('#dailywordMain', timeout=30000)

                # 获取内容 - 与 scraper.js 完全一致
                title_raw = await page.eval_on_selector('#dailywordVerse', 'el => el.innerText.trim()')
                content_raw = await page.eval_on_selector('#dailywordMain', 'el => el.innerText.trim()')

                try:
                    note_raw = await page.eval_on_selector('#dailywordNote', 'el => el.innerText.trim()')
                except:
                    note_raw = ''

                await browser.close()
                browser = None

                print(f"Title: {title_raw[:50]}..." if title_raw else "Title: empty")
                print(f"Content: {content_raw[:50]}..." if content_raw else "Content: empty")

                if not title_raw and not content_raw:
                    print("Elements not found or empty")
                    continue

                # 清理内容 - 与 scraper.js 逻辑一致
                # 清理标题：移除日期后缀、标题前缀、引号
                cleaned_title = re.sub(r'\s*\d{4}年\d{1,2}月\d{1,2}日$', '', title_raw)
                cleaned_title = re.sub(r'^[🌹✿]圣徒日历 \d{1,2}\.\d{1,2}[🌹✿]\s*', '', cleaned_title)
                cleaned_title = re.sub(r'^[「"]', '', cleaned_title)
                cleaned_title = re.sub(r'[」"]$', '', cleaned_title)
                cleaned_title = cleaned_title.strip()

                cleaned_content = strip_title_only(content_raw)
                cleaned_note = strip_title_only(note_raw)

                # 格式化日期标题
                formatted_date = f"{month:02d}.{day:02d}"

                # 构建完整内容 - 网页已包含版权信息，不再追加
                # 在 content 和 note 之间添加换行
                note_part = f"\n\n{cleaned_note}" if cleaned_note else ""
                full_content = f" 🌹圣徒日历 {formatted_date}🌹\n\n{cleaned_title}\n\n{cleaned_content}{note_part}"

                print('Successfully fetched saint calendar content.')
                return full_content, current_date

        except Exception as e:
            print(f"Attempt {attempt + 1} for saint calendar failed: {str(e)}")
            if browser:
                try:
                    await browser.close()
                except:
                    pass

        if attempt < max_attempts - 1:
            wait_time = 3 * (attempt + 1)
            print(f"Waiting {wait_time}s before retry...")
            await asyncio.sleep(wait_time)

    print(f"Max retries ({max_attempts}) reached. Failed to fetch saint calendar.")
    return None, current_date


def get_bible_reading_plan():
    """
    从本地 data/reading-plans.json 读取每日读经计划
    """
    beijing_tz = pytz.timezone('Asia/Shanghai')
    current_date = datetime.now(beijing_tz)
    year = current_date.year
    month = current_date.month
    day = current_date.day

    try:
        script_dir = os.path.dirname(os.path.abspath(__file__))
        json_path = os.path.join(script_dir, '..', 'data', 'reading-plans.json')

        if not os.path.exists(json_path):
            json_path = os.path.join(os.getcwd(), 'data', 'reading-plans.json')

        if not os.path.exists(json_path):
            print(f"reading-plans.json not found")
            return None, current_date

        with open(json_path, 'r', encoding='utf-8') as f:
            plans_raw = json.load(f)

        if isinstance(plans_raw, list):
            plans = plans_raw
        elif isinstance(plans_raw, dict):
            plans = plans_raw.get('data', [])
        else:
            plans = []

        if not isinstance(plans, list):
            print("reading-plans.json has unexpected structure (expected list or {data: [...]})")
            return None, current_date

        target_ids = [f"{month}-{day}", f"{month:02d}-{day:02d}"]
        plan_data = None
        for plan in plans:
            if plan.get('id') in target_ids or plan.get('date') in target_ids:
                plan_data = plan
                break

        if not plan_data:
            print(f"No reading plan found for {target_ids}")
            return None, current_date

        content = plan_data.get('content', '')
        if '{YEAR}' in content:
            content = content.replace('{YEAR}', str(year))
            plan_data['content'] = content

        matched_id = plan_data.get('id') or plan_data.get('date') or ','.join(target_ids)
        print(f"Successfully loaded reading plan for {matched_id}: {plan_data.get('chapters', [])}")
        return plan_data, current_date

    except Exception as e:
        print(f"Failed to load reading plan: {str(e)}")
        return None, current_date


def upload_to_gist(daily_word_content, reading_plan_data, current_date):
    """上传内容到 Gist"""
    token = os.environ.get('GITHUB_TOKEN')
    gist_id = os.environ.get('GIST_ID')

    if not token or not gist_id:
        print("Missing GITHUB_TOKEN or GIST_ID environment variables")
        return False

    url = f"https://api.github.com/gists/{gist_id}"
    headers = {
        "Authorization": f"token {token}",
        "Accept": "application/vnd.github.v3+json"
    }

    date_str = current_date.strftime("%Y-%m-%d")

    files = {
        "metadata.json": {
            "content": json.dumps({
                "date": date_str,
                "updated_at": datetime.now(pytz.UTC).isoformat()
            }, ensure_ascii=False)
        }
    }

    if daily_word_content:
        files["daily_word.txt"] = {"content": daily_word_content}

    if reading_plan_data:
        files["bible_reading_plan.txt"] = {
            "content": reading_plan_data.get('content', '')
        }

    data = {"files": files}

    print("Uploading to Gist...")
    response = requests.patch(url, json=data, headers=headers)

    if response.status_code == 200:
        print("Content successfully uploaded to Gist")
        updated_gist = requests.get(url, headers=headers).json()

        if 'daily_word.txt' in updated_gist['files']:
            uploaded_content = updated_gist['files']['daily_word.txt']['content']
            print(f"Verified daily_word.txt:\n{uploaded_content[:200]}...")

        if 'bible_reading_plan.txt' in updated_gist['files']:
            uploaded_plan = updated_gist['files']['bible_reading_plan.txt']['content']
            print(f"Verified bible_reading_plan.txt:\n{uploaded_plan[:200]}...")

        return True
    else:
        print(f"Failed to upload content. Status code: {response.status_code}")
        print(f"Response: {response.text}")
        return False


async def main():
    try:
        daily_word_content, current_date = await get_daily_word()
        reading_plan_data, _ = get_bible_reading_plan()

        if daily_word_content or reading_plan_data:
            success = upload_to_gist(daily_word_content, reading_plan_data, current_date)
            if not success:
                exit(1)
        else:
            print("Skipping upload due to fetch error")
            exit(1)
    except Exception as e:
        print(f"An error occurred: {str(e)}")
        import traceback
        traceback.print_exc()
        exit(1)


if __name__ == "__main__":
    asyncio.run(main())
