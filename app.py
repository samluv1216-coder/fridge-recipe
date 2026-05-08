from flask import Flask, render_template, request, jsonify
import anthropic
import base64
import json
import re
import os

app = Flask(__name__)


def get_client():
    return anthropic.Anthropic(api_key=os.environ.get("ANTHROPIC_API_KEY"))


def extract_json(text):
    text = text.strip()
    json_match = re.search(r"\{[\s\S]*\}", text)
    if json_match:
        try:
            return json.loads(json_match.group())
        except json.JSONDecodeError:
            pass
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return None


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/analyze-image", methods=["POST"])
def analyze_image():
    if "image" not in request.files:
        return jsonify({"error": "이미지가 없습니다"}), 400

    image_file = request.files["image"]
    image_data = base64.standard_b64encode(image_file.read()).decode("utf-8")
    media_type = image_file.content_type or "image/jpeg"

    if media_type not in ["image/jpeg", "image/png", "image/gif", "image/webp"]:
        media_type = "image/jpeg"

    client = get_client()

    message = client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=1024,
        messages=[
            {
                "role": "user",
                "content": [
                    {
                        "type": "image",
                        "source": {
                            "type": "base64",
                            "media_type": media_type,
                            "data": image_data,
                        },
                    },
                    {
                        "type": "text",
                        "text": (
                            "이 사진에서 보이는 식재료를 모두 한국어로 나열해주세요.\n"
                            "반드시 아래 JSON 형식으로만 응답하세요. 다른 텍스트 없이 JSON만 출력하세요:\n"
                            '{"ingredients": ["재료1", "재료2", "재료3"]}\n\n'
                            "식재료가 없거나 확인이 어려운 경우:\n"
                            '{"ingredients": [], "message": "식재료를 찾을 수 없습니다"}'
                        ),
                    },
                ],
            }
        ],
    )

    result = extract_json(message.content[0].text)
    if result and "ingredients" in result:
        return jsonify(result)

    return jsonify({"ingredients": [], "message": "재료 인식에 실패했습니다"})


@app.route("/get-recipes", methods=["POST"])
def get_recipes():
    data = request.json
    ingredients = data.get("ingredients", [])

    if not ingredients:
        return jsonify({"error": "재료를 선택해주세요"}), 400

    ingredients_text = ", ".join(ingredients)
    client = get_client()

    message = client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=4096,
        messages=[
            {
                "role": "user",
                "content": (
                    f"다음 재료들로 만들 수 있는 요리 레시피를 정확히 3가지 추천해주세요.\n"
                    f"주어진 재료 중 일부만 사용해도 됩니다.\n\n"
                    f"사용 가능한 재료: {ingredients_text}\n\n"
                    "반드시 아래 JSON 형식으로만 응답하세요. JSON 외 텍스트는 절대 포함하지 마세요:\n"
                    "{\n"
                    '  "recipes": [\n'
                    "    {\n"
                    '      "name": "요리명",\n'
                    '      "emoji": "요리와 어울리는 이모지 1개",\n'
                    '      "difficulty": "쉬움 또는 보통 또는 어려움",\n'
                    '      "time": "조리시간(숫자만, 예: 20)",\n'
                    '      "servings": "몇 인분(숫자만, 예: 2)",\n'
                    '      "description": "요리 소개 1-2문장",\n'
                    '      "all_ingredients": ["재료1 적당량", "재료2 2개", "재료3 1큰술"],\n'
                    '      "steps": [\n'
                    '        "1. 첫 번째 단계",\n'
                    '        "2. 두 번째 단계",\n'
                    '        "3. 세 번째 단계",\n'
                    '        "4. 네 번째 단계",\n'
                    '        "5. 다섯 번째 단계"\n'
                    "      ],\n"
                    '      "tip": "요리 팁 또는 변형 아이디어"\n'
                    "    }\n"
                    "  ]\n"
                    "}"
                ),
            }
        ],
    )

    result = extract_json(message.content[0].text)
    if result and "recipes" in result:
        return jsonify(result)

    return jsonify({"error": "레시피 생성에 실패했습니다. 다시 시도해주세요."})


if __name__ == "__main__":
    app.run(debug=True, port=5000)
