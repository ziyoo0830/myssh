# -*- coding: utf-8 -*-
"""生成微信贴图号的搞笑新闻卡片（3:4 竖图，1080x1440）。"""
import os
from PIL import Image, ImageDraw, ImageFont

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cards")
os.makedirs(OUT, exist_ok=True)

W, H = 1080, 1440
FONT_R = r"C:\Windows\Fonts\msyh.ttc"
FONT_B = r"C:\Windows\Fonts\msyhbd.ttc"

# 配色
BG = (250, 248, 244)
INK = (32, 30, 28)
INK2 = (90, 86, 82)
ACCENT = (214, 64, 52)
ACCENT2 = (24, 108, 168)
MUTED = (150, 145, 140)


def F(path, size):
    return ImageFont.truetype(path, size)


def wrap(draw, text, font, max_w):
    """按像素宽度逐字折行（适配中文）。"""
    lines, cur = [], ""
    for ch in text:
        if ch == "\n":
            lines.append(cur)
            cur = ""
            continue
        test = cur + ch
        if draw.textlength(test, font=font) > max_w and cur:
            lines.append(cur)
            cur = ch
        else:
            cur = test
    if cur:
        lines.append(cur)
    return lines


def new_card():
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    # 顶部色条
    d.rectangle([0, 0, W, 12], fill=ACCENT)
    return img, d


def draw_tag(d, text, x, y, color=ACCENT, fs=30):
    f = F(FONT_B, fs)
    tw = d.textlength(text, font=f)
    pad = 18
    d.rounded_rectangle([x, y, x + tw + pad * 2, y + fs + 20], radius=(fs + 20) // 2,
                        outline=color, width=3)
    d.text((x + pad, y + 9), text, font=f, fill=color)
    return y + fs + 20


def draw_footer(d, idx, total):
    """页脚固定在底部；返回可用内容的下边界。"""
    top = H - 150
    f = F(FONT_R, 28)
    d.line([80, top, W - 80, top], fill=(220, 214, 206), width=2)
    d.text((80, top + 25), "日常小事，都是乐子", font=f, fill=MUTED)
    p = f"{idx} / {total}"
    d.text((W - 80 - d.textlength(p, font=f), top + 25), p, font=f, fill=MUTED)
    return top


CONTENT_BOTTOM = H - 170  # 正文可用底线


def check_bounds(name, y, warn=None):
    """内容越界检查：超过正文底线时打印警告。"""
    if y > CONTENT_BOTTOM:
        msg = f"[WARN] {name}: 内容底部 y={y} 超出底线 {CONTENT_BOTTOM}（溢出 {y - CONTENT_BOTTOM}px）"
        print(msg)
        if warn:
            print(f"       提示：{warn}")



# ---------------- 卡片 1：封面 ----------------
def card_cover():
    img, d = new_image_bg()
    # 大标题
    f_big = F(FONT_B, 108)
    f_sub = F(FONT_R, 46)
    f_sm = F(FONT_R, 34)

    d.text((80, 210), "今天的", font=f_big, fill=INK)
    d.text((80, 340), "生活小事", font=f_big, fill=ACCENT)
    d.text((80, 480), "都挺好笑", font=f_big, fill=INK)

    # 副标题块
    d.rectangle([80, 660, 92, 900], fill=ACCENT)
    subs = [
        "鸡毛为什么做不了羽绒服",
        "车厘子到家就烂的秘密",
        "发芽土豆到底能不能吃",
    ]
    y = 670
    for s in subs:
        d.text((124, y), s, font=f_sub, fill=INK2)
        y += 80

    d.text((80, 1000), "三件日常小事 · 冷知识含量 100%", font=f_sm, fill=MUTED)
    return img


def new_image_bg():
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, W, 12], fill=ACCENT)
    # 右下角装饰圆
    d.ellipse([W - 300, H - 380, W + 120, H + 40], fill=(238, 232, 222))
    return img, d


# ---------------- 卡片 2：鸡绒服 ----------------
def card_chicken():
    img, d = new_card()
    y = 90
    draw_tag(d, "冷知识 · 羽绒服", 80, y)
    y += 90

    f_t = F(FONT_B, 68)
    f_body = F(FONT_R, 40)
    f_quote = F(FONT_B, 42)
    f_small = F(FONT_R, 34)

    for ln in wrap(d, "为什么只有鸭绒鹅绒\n没有「鸡绒服」？", f_t, W - 160):
        d.text((80, y), ln, font=f_t, fill=INK)
        y += 92

    y += 30
    # 引言块
    q = "鸭绒鹅绒像许多把小扇子团成的\n蓬松绒球。\n鸡绒像一把打开的扇子，\n单薄而扁平，压根不保暖。"
    qlines = []
    for seg in q.split("\n"):
        qlines.extend(wrap(d, seg, f_quote, W - 240))
    bh = len(qlines) * 58 + 52
    d.rounded_rectangle([80, y, W - 80, y + bh], radius=16, fill=(255, 255, 255),
                        outline=(226, 220, 212), width=2)
    d.rectangle([80, y, 88, y + bh], fill=ACCENT2)
    yy = y + 26
    for ln in qlines:
        d.text((120, yy), ln, font=f_quote, fill=INK2)
        yy += 58
    y += bh + 34

    # 三个原因
    reasons = [
        ("产量悬殊", "鸭 30~50 克 / 只，鸡不到 5 克 / 只。做一件羽绒服，鸡要上百只「众筹」。"),
        ("扎人", "鸡毛羽轴坚硬，容易从面料缝隙里刺出来，穿着有「扎心」感。"),
        ("会臭", "鸭鹅尾脂腺发达、羽毛有油脂层；鸡没有，遇水易吸湿腐烂、发臭。"),
    ]
    for i, (t, b) in enumerate(reasons, 1):
        # 序号圆
        d.ellipse([80, y + 4, 132, y + 56], fill=ACCENT)
        nf = F(FONT_B, 32)
        d.text((96, y + 14), str(i), font=nf, fill=(255, 255, 255))
        d.text((152, y), t, font=F(FONT_B, 40), fill=INK)
        y += 56
        for ln in wrap(d, b, f_small, W - 240):
            d.text((152, y), ln, font=f_small, fill=INK2)
            y += 46
        y += 16

    # 结尾一句
    y += 4
    end_f = F(FONT_B, 34)
    end_lines = wrap(d, "鸡毛这辈子最大的遗憾，就是生错了物种。", end_f, W - 260)
    end_h = len(end_lines) * 46 + 44
    d.rounded_rectangle([80, y, W - 80, y + end_h], radius=14, fill=(255, 245, 228))
    yy = y + 22
    for ln in end_lines:
        d.text((112, yy), ln, font=end_f, fill=(150, 96, 20))
        yy += 46

    check_bounds("卡片2-鸡绒服", y + end_h)
    draw_footer(d, 2, 4)
    return img


# ---------------- 卡片 3：车厘子 ----------------
def card_cherry():
    img, d = new_card()
    y = 90
    draw_tag(d, "反常识 · 水果保鲜", 80, y, color=ACCENT2)
    y += 90

    f_t = F(FONT_B, 66)
    f_body = F(FONT_R, 40)
    f_small = F(FONT_R, 34)

    for ln in wrap(d, "车厘子漂洋过海一个月不坏\n到家三天就软了", f_t, W - 160):
        d.text((80, y), ln, font=f_t, fill=INK)
        y += 90

    y += 20
    for ln in wrap(d, "不是科技狠活。是分装的时候，\n「护体神功」被破了。", f_body, W - 160):
        d.text((80, y), ln, font=f_body, fill=ACCENT)
        y += 58

    y += 40
    # 流程表
    d.text((80, y), "完整保鲜链", font=F(FONT_B, 38), fill=INK)
    y += 70
    steps = [
        ("种植期", "施钙肥，果肉更硬、更耐颠簸"),
        ("采摘后 3~4 小时", "冰水预冷，食用级消毒剂清洗"),
        ("封装", "充气调气体（增氮减氧）"),
        ("同箱", "放 1-MCP 乙烯吸附剂，抑制催熟"),
        ("运输", "全程冷链"),
    ]
    for k, v in steps:
        d.text((80, y), k, font=F(FONT_B, 33), fill=ACCENT2)
        y += 44
        for ln in wrap(d, v, f_small, W - 160):
            d.text((80, y), ln, font=f_small, fill=INK2)
            y += 44
        y += 10

    y += 12
    note_f = F(FONT_R, 36)
    note_lines = wrap(d, "分装后气调气体散尽，果实开始正常呼吸——坏得就快了。", note_f, W - 240)
    box_h = len(note_lines) * 52 + 56
    d.rounded_rectangle([80, y, W - 80, y + box_h], radius=14, fill=(255, 245, 228))
    yy = y + 28
    for ln in note_lines:
        d.text((110, yy), ln, font=note_f, fill=(150, 96, 20))
        yy += 52
    y += box_h

    check_bounds("卡片3-车厘子", y)
    draw_footer(d, 3, 4)
    return img


# ---------------- 卡片 4：土豆 ----------------
def card_potato():
    img, d = new_card()
    y = 90
    draw_tag(d, "实用 · 厨房避坑", 80, y, color=(70, 130, 70))
    y += 90

    f_t = F(FONT_B, 66)
    f_body = F(FONT_R, 40)
    f_small = F(FONT_R, 34)

    for ln in wrap(d, "发芽的土豆不能吃\n那放软放皱的呢？", f_t, W - 160):
        d.text((80, y), ln, font=f_t, fill=INK)
        y += 90

    y += 30
    rows = [
        ("成熟完好", "2~10 毫克", (70, 140, 70)),
        ("发芽 / 变绿 / 发皱", "35~40 毫克", ACCENT),
    ]
    d.text((80, y), "龙葵素含量（每 100 克）", font=F(FONT_B, 34), fill=INK)
    y += 62
    for k, v, c in rows:
        d.rounded_rectangle([80, y, W - 80, y + 88], radius=12, fill=(255, 255, 255),
                            outline=(228, 222, 214), width=2)
        d.text((108, y + 22), k, font=F(FONT_R, 36), fill=INK)
        fv = F(FONT_B, 40)
        d.text((W - 108 - d.textlength(v, font=fv), y + 20), v, font=fv, fill=c)
        y += 104

    y += 26
    for ln in wrap(d, "成年人摄入超过 20 毫克就会中毒。\n挖芽、削皮都不保险。", f_body, W - 160):
        d.text((80, y), ln, font=f_body, fill=ACCENT)
        y += 58

    y += 40
    d.rounded_rectangle([80, y, W - 80, y + 250], radius=14, fill=(240, 246, 252))
    d.rectangle([80, y, 88, y + 250], fill=ACCENT2)
    d.text((118, y + 28), "医生最想提醒的", font=F(FONT_B, 36), fill=ACCENT2)
    yy = y + 88
    tip = "临床上见得最多的，反而是那种发皱、发软、不发芽也不发绿的土豆，龙葵素同样很高。"
    for ln in wrap(d, tip, f_small, W - 240):
        d.text((118, yy), ln, font=f_small, fill=INK2)
        yy += 50
    y += 250 + 60

    # 结尾小结
    d.text((80, y), "买土豆别囤太多，", font=F(FONT_B, 40), fill=INK)
    d.text((80, y + 58), "发软发皱就扔。", font=F(FONT_B, 40), fill=ACCENT)

    check_bounds("卡片4-土豆", y + 58)
    draw_footer(d, 4, 4)
    return img



if __name__ == "__main__":
    cards = [
        ("01-cover.png", card_cover(), None),
        ("02-chicken.png", card_chicken(), 0),
        ("03-cherry.png", card_cherry(), 0),
        ("04-potato.png", card_potato(), 0),
    ]
    for name, img, _ in cards:
        p = os.path.join(OUT, name)
        img.save(p, "PNG", optimize=True)
        print(f"{name}  {img.size[0]}x{img.size[1]}  {os.path.getsize(p)//1024} KB")
    print("done ->", OUT)
