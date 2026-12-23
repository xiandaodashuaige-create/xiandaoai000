import json
J='jobs/c2b831d3-3ac0-460d-93d5-7976acc5c021/'
bp="""You are a senior short-video ad director. Break down this Chinese ad video precisely so another team can reproduce its METHOD (not its content). Output one JSON object only, text values in Simplified Chinese:
{"duration":number,"hook":{"type":string,"why_it_stops_scroll":string},"shots":[{"start":number,"end":number,"role":"hook|pain|promise|proof|process|offer|cta","framing":string,"camera":string,"visual":string,"onscreen_text":string,"text_style":string,"voiceover":string}],"pace":{"avg_shot_seconds":number,"chars_per_second":number},"audio":{"music":string,"voice_emotion":string,"sfx":string},"persistent_text":string,"selling_order":[string],"cta":{"spoken":string,"visual":string},"risks":[string],"copy_this":[string],"do_not_copy":[string]}
Rules: one entry per real cut, including every B-roll cutaway; start/end in seconds with one decimal; transcribe voiceover and on-screen text exactly; write what you really see and hear, use an empty string when unsure."""
plan={"models":{"gemini":"gemini-3.8-flash","gpt":"openai/gpt-6-luna","video":"gemini-omni-1.2-flash","music":"lyria-3-clip-preview"},
"files":{"ref":{"bucket":"video-agent-inputs","path":J+"6f9cc1cf624d24f2fcdda0b1b9f55ee8181620745a37935c6fc240157adb0707/80529359-11e9-4151-993d-39595b2514d2-ref-peer-meiye-20261219.mp4"},
"flow":{"bucket":"video-agent-results","path":J+"ad4af2b404a0c5de39b5ebe9c249bdcb4bcd5f5bda8271901d8fece6aae57b17/2eb054b4-71df-4ce0-9435-631eaa6d258b-flow-video.mp4"}},
"breakdownPrompt":bp,
"listenPrompt":'Transcribe the speech exactly as heard, in Simplified Chinese. JSON only: {"language":string,"phrases":[{"start":number,"end":number,"text":string}],"mispronounced":[string]}. Split into phrases of at most 10 characters; times in seconds with two decimals.',
"musicPrompt":"30 second instrumental background track for a fast Chinese short-video ad: energetic, confident, punchy drums, bright synth plucks, 128 BPM, strong hit in the first second, no vocals.",
"style":"","shots":{}}
plan["models"]["tts"]="gemini-3.8-flash-tts"
plan["pinyinPrompt"]='Write exactly what is spoken, as JSON {"pinyin_with_tone_marks":string,"hanzi":string,"unclear":[string]}. Go syllable by syllable, do not correct to likely words. Also list anything spoken in English.'
plan["listenTts"]=1
plan["tts"]="Read in an upbeat, warm, confident young Malaysian Chinese businesswoman's voice, fast sales-video pace, natural Mandarin: 现在就 WhatsApp 我们，免费帮你看看你的店！"
json.dump(plan,open('api/_lab-plan.json','w'),ensure_ascii=False,indent=1)
P="Photorealistic vertical phone-shot marketing video, 9:16. A confident Malaysian Chinese businesswoman in her early 30s, shoulder-length black hair, fitted cobalt-blue blazer over a white top, small wireless lapel mic. "
plan["style"]="Natural skin texture, real handheld phone look, bright tropical daylight. No subtitles, no captions, no on-screen text, no logos, no platform icons, no background music."
plan["shots"]={
"p1":{"seconds":8,"prompt":P+"She walks straight toward the camera outside a modern Malaysian shoplot beauty salon and speaks at once, in the first instant, with strong energy, big hand gestures and a fast, punchy sales pace. She says in Mandarin Chinese, exactly: \"我挑战，每个城市只帮一位美容院老板！广告我来负责，你只管做好服务。很多店不是手艺不好，是没人知道你！\""},
"b1":{"seconds":3,"prompt":"Slow push-in inside a beautiful but completely empty small Malaysian beauty salon in the afternoon. The Malaysian Chinese owner, a woman in her 40s in a beige uniform, sits alone at the reception desk, chin on hand, sighs and looks at the quiet doorway and empty chairs. Nobody speaks."},
"b2":{"seconds":4,"prompt":"Close handheld shot in a beauty salon treatment room. A beautician in a beige uniform is applying a cream mask to a client lying down, both gloved hands covered in cream. A phone on the trolley beside her lights up and vibrates again and again; she glances at it anxiously but cannot touch it. The phone screen is turned away from camera. Nobody speaks."},
"b3":{"seconds":4,"prompt":"Lively Malaysian beauty salon in bright daylight: the glass door opens and three cheerful women customers, Chinese and Malay, walk in chatting, the smiling owner in a beige uniform greets them at the reception, other clients already waiting on the sofa. Energetic handheld tracking shot. No clear words are spoken."},
"b4":{"seconds":3,"prompt":"Close shot: a relaxed woman client after a facial treatment looks into a hand mirror and smiles happily, the beautician in a beige uniform behind her smiles too, warm bright salon. Nobody speaks."}}
plan["models"]["tts"]="gemini-3.8-flash-tts"
plan["pinyinPrompt"]='Write exactly what is spoken, as JSON {"pinyin_with_tone_marks":string,"hanzi":string,"unclear":[string]}. Go syllable by syllable, do not correct to likely words. Also list anything spoken in English.'
plan["listenTts"]=1
plan["tts"]="Read in an upbeat, warm, confident young Malaysian Chinese businesswoman's voice, fast sales-video pace, natural Mandarin: 现在就 WhatsApp 我们，免费帮你看看你的店！"
json.dump(plan,open('api/_lab-plan.json','w'),ensure_ascii=False,indent=1)
import base64
plan["images"]={"p1":base64.b64encode(open('/home/claude/lab/face.jpg','rb').read()).decode()}
Q="Use the woman in the reference image as the only presenter: identical face, hair, cobalt-blue blazer, white top and lapel mic. Photorealistic vertical handheld phone video. "
T=" She starts speaking at once, fast and punchy like a top sales host, and finishes the whole line before the clip ends. Every shop sign and surface is blank, with no lettering. She says in Mandarin Chinese, exactly: "
plan["shots"].update({
"p1b":{"seconds":7,"from":"p1","prompt":Q+"She strides toward the camera along a sunny Malaysian shoplot street, confident challenging smile, pointing at the viewer on the first word."+T+"\"我挑战，每个城市只帮一位美容院老板！广告我来负责，你只管做好服务。\""},
"p2":{"seconds":8,"from":"p1","prompt":Q+"Inside a bright modern beauty salon, medium close-up, sincere worried look, she leans in, palm to chest, then mimes a buzzing phone."+T+"\"很多店不是手艺不好，是没人知道你。手上在做脸，消息响了没空回，客人就走了。\""},
"p3":{"seconds":8,"from":"p1","prompt":Q+"Inside a bright modern beauty salon beside the reception desk, medium shot, energetic, counting three points on her fingers, then a confident open palm."+T+"\"这是我们鹿联（读作 lù lián，第四声和第二声）的 AI 广告员工，帮你写文案、做海报、投广告。客人来问，马上接住。\" The brand name 鹿联 must be pronounced clearly as lù lián."},
"p4":{"seconds":6,"from":"p1","prompt":Q+"Inside a bright modern beauty salon beside the reception desk, medium shot, warm confident smile, open hands, a firm nod at the end."+T+"\"老板，你只管专心做好服务。写广告、回消息这些事，交给它来盯！\""},
"c0":{"seconds":3,"from":"p1","prompt":Q+"Plain light-grey studio background, waist-up, centred in the lower two thirds of the frame. She holds one exaggerated viral-thumbnail pose for the whole clip: delighted surprise, mouth open, eyes wide, one hand pointing up at the empty space above her head. She does not speak."}})
plan["models"]["tts"]="gemini-3.8-flash-tts"
plan["pinyinPrompt"]='Write exactly what is spoken, as JSON {"pinyin_with_tone_marks":string,"hanzi":string,"unclear":[string]}. Go syllable by syllable, do not correct to likely words. Also list anything spoken in English.'
plan["listenTts"]=1
plan["tts"]="Read in an upbeat, warm, confident young Malaysian Chinese businesswoman's voice, fast sales-video pace, natural Mandarin: 现在就 WhatsApp 我们，免费帮你看看你的店！"
json.dump(plan,open('api/_lab-plan.json','w'),ensure_ascii=False,indent=1)
