# planabot

텔레그램에서 Hitomi 갤러리 조회, 링크 정리, 프라나 AI 응답을 함께 처리하는 봇입니다.

- Rust 봇 본체: `core/`
- TypeScript 기반 planabrain CLI: `planabrain/`
- 운영 배포: Dokploy 빌드-온-푸시 (`docker-compose.dokploy.yml`)

## 주요 기능

- Hitomi 갤러리 조회
- 갤러리 뷰어 HTML을 send.vis.ee로 올려 개인 채팅으로 전달
- YouTube, Spotify, Apple Music 추적 파라미터 정리
- Spotify, YouTube Music, Apple Music 링크는 표지·제목·아티스트 카드 이미지와 함께 전달
- YouTube 영상 링크는 텔레그램 미리보기 대신 썸네일·제목·채널 이름과 함께 전달하고, 짧은 주소와 쇼츠 주소는 일반 영상 주소로 변환. 링크가 여럿이면 첫 영상의 썸네일만 붙임. 썸네일을 받지 못했거나 글이 길어 사진 설명에 담기지 않는 깨끗한 링크, 갤러리 주소와 함께 보낸 깨끗한 링크는 그대로 둠
- X/Twitter → `fxtwitter`, Instagram 릴/게시물 → 채팅 미리보기 전송
- Threads 포스트 링크 추적 파라미터 정리
- 구글 공유 링크(share.google)를 실제 주소로 변환
- 일정/타이머 등록과 예약 메시지 전송
- `프라나야` 호출 기반 AI 응답
- 그룹 채팅 답장 체인 기준 맥락 유지
- 이미지 입력 분석
- 웹 검색 기반 최신 정보 응답
- 대화에 나온 웹 링크를 모델이 필요하다고 판단할 때 안전하게 읽는 `web_fetch` 도구
- 장기 메모리와 그룹 공용 메모리
- 응답 잘림 감지 후 자동 이어쓰기
- codex 게이트웨이, Claude API(platform.claude.com), OpenRouter 중 하나를 응답 제공자로 선택해 모델 호출

## 저장소 구조

```text
core/                       Rust 텔레그램 봇
hiromi/                     갤러리 다운로드와 뷰어 HTML 공유 CLI
send-vis-ee-api/            send.vis.ee 업로드 라이브러리
planabrain/                 TypeScript CLI, 메모리, 검색, provider 연동
scripts/                    로컬 빌드 보조 스크립트
docker-compose.yml          로컬 개발용 compose
docker-compose.dokploy.yml  Dokploy 빌드-온-푸시용 compose
```

## 빠른 시작

1. `.env.example`을 복사해 `.env`를 만듭니다.

```bash
cp .env.example .env
```

2. 최소 필수값을 채웁니다.

```dotenv
TELEGRAM_API_TOKEN=123456:ABC-YourRealToken
CODEX_GATEWAY_API_KEY=cg_YOUR_KEY_HERE
PLANABRAIN_CODEX_BASE_URL=http://192.168.0.9:8080/v1
PLANABRAIN_ALLOWED_CHAT_IDS=-1001234567890
PLANABRAIN_ALLOWED_USER_IDS=123456789
```

3. planabrain 의존성을 설치합니다.

```bash
cd planabrain
npm ci
cd ..
```

4. 봇을 실행합니다.

```bash
cargo run --release
```

## 개발 명령

### Rust

```bash
cargo fmt
cargo clippy -- -D warnings
cargo test
cargo run --release
```

### planabrain

```bash
cd planabrain
npm run typecheck
npm run build
npm run dev
```

## 텔레그램 사용 방법

- Hitomi 조회
  - 전체 채팅: `!<ID>`
  - 개인 채팅: `<ID>`
  - 그룹: `@봇계정 <ID>`
  - `받기`로 단일 뷰어 HTML을 준비한 뒤, `다운로드`는 개인 채팅으로 보냅니다.
- 명령어
  - `/start`
  - `/ping`
  - `/version`
  - `/token`
  - `/memory`
  - `/forget`
  - `/memoryreset`
  - `/todo`
  - `/schedule`
  - `/timer`
  - `/groupinfo` (그룹 전용)
  - `/chat_id` (개인 채팅 전용, 개인 채팅 명령 목록에만 표시)
  - `/donation`
- AI 호출
  - `프라나야`로 시작하는 메시지
  - 일반 텍스트, 캡션, 답장, 답장 이미지까지 함께 반영
- 일정/타이머
  - `/schedule`로 등록된 일정 확인
  - `/schedule 내일 오후 3시 회의 준비`처럼 일정 등록. 명령으로 등록할 때는 "창문 닫았어?"처럼 물음표나 '할까'가 든 제목도 그대로 받습니다. "/schedule 내일 오후 3시 주문 취소 전화하기"처럼 시각이 있고 취소 말 뒤에 부탁하는 말이 없으면 취소가 아니라 등록으로 읽습니다. 명령에서 취소 부탁으로 읽지 못한 문장은 "취소하라는 말로 읽지 못했습니다."와 함께 다시 말해 달라고 합니다.
  - "3시 반", "3시반에", "3시 반엔", "3시 반즈음", "3시 반까진"은 30분으로 읽고, "3시반퇴근"처럼 '시'에 붙여 쓴 '반'은 늘 30분으로 읽습니다. 띄어 쓴 "반려견", "반찬", "반차"처럼 '반'으로 시작하는 낱말은 시각으로 읽지 않습니다.
  - 제목에서는 "등록해 주세요", "알려 줄래?", "맞춰놔", "알려 주셈", "등록하세요", "^^" 같은 부탁 말과 시각 바로 뒤에 붙여 쓴 "엔", "즈음", "까진"과 띄어 쓴 "까지", "부터", "즈음"처럼 두 글자 이상인 조사를 뺍니다. "8시 만 보 걷기", "4시 요 앞 마트"처럼 띄어 쓴 한 글자 낱말은 제목으로 남깁니다. "추가근무", "등록금", "알림장", "예약금", "일정표", "환경설정", "에어컨"처럼 명령어나 조사로 시작하거나 끝나는 낱말은 그대로 둡니다.
  - `/timer 10분 물 확인`처럼 타이머 등록
  - 자연어로 일정 취소와 목록 확인
  - 취소는 번호나 정확한 제목, 또는 알림 하나에만 걸리는 이름일 때만 합니다. 제목과 똑같지 않은 한 글자 대상, 여러 알림에 걸리는 이름, 같은 제목이 둘인 알림, 없는 번호는 취소하지 않고 "확인 필요."와 함께 목록을 보여 주며 다시 말해 달라고 합니다. 같은 제목이 둘이면 번호로, 그 밖에는 번호나 정확한 제목으로 말해 달라고 합니다. "물병 챙기기"처럼 짧은 제목("물")을 낱말 안에만 품은 말로는 취소하지 않습니다.
  - "톡 삭제 알림 취소해줘"처럼 제목에 든 취소 말은 제목으로 남깁니다. "2번 거", "2번째 거"는 번호로 읽고, "1, 3번", "이번", 대답으로 쓴 "네"는 번호로 읽지 않습니다.
  - 취소와 등록은 "취소해줘", "지워", "등록 부탁해", "취소해 주시겠습니까?", "취소해 주면 안 될까?"처럼 부탁하는 말이 있을 때만 합니다. "취소해 주셔요", "취소하셈", "취소합시다", "취소해 주십쇼", "취소를 해 줘", "취소해^^", "취소 ㅇㅇ"도 부탁으로 읽습니다. "취소 안 할래", "취소했어요", "취소했던가", "내일쯤 취소할게", "취소하라던데", "취소해 주라더라", "취소해 줘야 한대", "취소해 줘야 하나", "취소해 주면 안 돼", "늦어지면 취소해줘", "집에 가면 취소해줘", "손님 올 경우 취소해줘", "퇴근할 때 취소해줘", "등록 안 할래", "맞춰 둘지 고민이야"처럼 부정, 지난 일, 망설임, 계획, 전언, 조건을 말하는 문장에는 취소하거나 등록하지 않습니다. "취소해 줘서 고마워", "지워 주셔서 감사해요", "지워 놔서 다행이다", "삭제해 둬서 고마워", "취소해 주시니 편하네요", "취소 부탁드려서 죄송해요", "취소시켜야 해서 바빠", "등록해 줘서 고마워"처럼 부탁하는 말 바로 뒤에 이유나 인사가 이어지면 실행하지 않습니다. "3번 알림 지워 줘. 어제 등록해 놔서 헷갈려"처럼 다른 동사에 붙은 이유는 실행을 막지 않습니다. "주시", "주실", "주셔", "주면", "줄 수"는 "주시겠어요", "주실래요", "주실 수 있나요", "주시면 고맙겠습니다", "주시기를 바랍니다", "주셔야 할 것 같아요", "주셔도 돼요", "주셨으면 좋겠어요", "줄 수 있어?"처럼 정해진 뒷말이 올 때만 부탁으로 읽고, "지워 주시지 마세요", "삭제해 주시면 안 됩니다", "취소해 주실 필요 없어요", "지워 주시던데요", "취소해 주셔도 소용없어요", "취소해 줄 수도 있었는데"에는 실행하지 않습니다. 이렇게 이어지는 꼴("주시", "주실", "주셔", "주면", "줄 수", "부탁", "고 싶")은 그 뒤에서 문장이나 절이 끝날 때만 부탁으로 읽습니다. 쉼표는 "프라나", "선생님", "고마워", "꼭", "제발" 같은 낱말 하나가 붙을 때만 절 끝으로 봅니다. 그래서 "주시면 좋을 게 없어요", "주시면 고맙겠지만 오늘은 두세요", "주시면 좋겠다고 엄마가 그랬어요", "주실 수 있으면 좋겠다고 누나가 그랬어", "줄 수 있냐고 물어본 거야", "줄 수 있지만 그냥 둘래", "주시면 좋겠지만요, 오늘은 둘게요", "주면 좋을까"에는 실행하지 않습니다. 쉼표 뒤에 이유를 붙인 부탁은 AI가 답하고, 마침표로 이으면 실행합니다. "지워 줘서는 안 돼", "삭제해 줘선 안 돼요", "지워줘서고마워", "취소해 줘갖고", "지워 줘가지구", "지워 줘서인지", "지워 줘봤자", "취소해 줘도 될지 모르겠네"도 실행하지 않습니다. 따옴표(백틱, 『』 포함) 속 부탁 뒤에 "라고"가 오면("'… 지워 줘'라고 단톡에 올렸어") 전한 말로 봅니다. 부탁하는 말 바로 뒤가 "아니", "아닙니다", "됐어요", "그냥 둬", "그러던데", "하더라", "대요"로 시작하거나 "해도 될지 모르겠네", "도 될까", "했는데", "하고", "그러시던데"가 오면 취소도 등록도 하지 않습니다. "음", "ㅋㅋ", "근데", "잠깐만", "미안" 같은 말이 사이에 끼어도("… 취소해줘 ㅋㅋ 아니야") 같고, "그냥 두자", "그냥 두셔도 돼요", "말자", "음 아니지 7번"도 물린 말로 봅니다. "미안 잘못 보냄", "실수", "그거 말고", "하시네"도 같습니다. 부탁 바로 뒤의 "아니"는 "아니 진짜 너무 많아서"처럼 감탄으로 쓴 경우에도 물린 말로 봅니다. 다만 문장이 끝난 뒤 이어지는 "했어 아까", "하고 6번도"는 실행을 막지 않습니다. "꺼 주지 마", "꺼 줄 필요 없어", "빼 주면 안 돼"처럼 끄는 말을 부정하면 취소도 등록도 하지 않습니다. "꺼 주면 안 될까요?", "꺼 주시면 안 돼요?"처럼 부탁하는 물음은 그대로 실행합니다. "실수했다", "이거 아니다", "그게 아니라 6번"처럼 활용한 꼴도 물린 말로 봅니다. 끄는 말은 "꺼 주십시오", "해제 부탁해요"처럼 부탁 말이 붙으면 분류가 취소로 본 문장에서 그대로 실행합니다("… 지워 줘 아니 4번", "… 등록해 줘 아 아니다", "… 삭제해 주시면 좋겠대요", "… 지워 주면 좋댔어"). 부탁하는 말 앞(제목)이나 쉼표 뒤 이유에 든 "아니야", "그냥 둬"는 막지 않습니다. "부탁 드립니다", "부탁드리겠습니다", "부탁이야", "부탁요", "부탁할게", "하고 싶은데요", "하고 싶네요"와 끝에 붙은 "혹시", "지금", "진짜", "미리 감사합니다"도 부탁으로 읽습니다. "가능하면", "가능하시면", "웬만하면", "가급적이면", "괜찮으시다면", "될 수 있으면", "그렇다면"으로 시작하는 부탁은 조건으로 보지 않습니다. "시간 되면"은 문장 맨 앞(앞에 "혹시", "그럼"이 있어도 됨)에 있을 때만 부탁으로 읽고, "점심 시간 되면", "2시간 되면", "3시 되면"처럼 때를 정한 조건은 그대로 막습니다. 이 앞말과 "꼭", "혹시"는 취소 대상에서 빼고, 제목에서는 첫 시각보다 앞에 있을 때만 뺍니다. 분류 모델이 취소 문장을 등록으로, 등록 문장을 취소로 잘못 봐도 실행하지 않습니다. 분류가 취소라고 해도 취소하거나 끄는 말 없이 시각이나 "언제", "뭐", "이었나" 같은 물음말만 있으면 실행하지 않습니다. 끄는 말은 "꺼 줘", "빼 줘", "해제해 줘", "치워 줘"처럼 낱말로 쓸 때만 세고, "꺼내기", "빼먹지"는 끄는 말로 보지 않습니다. "알림 왔어", "울렸어"처럼 지난 일을 말하는 문장에도 실행하지 않습니다. 따옴표 안의 취소 부탁("'배송 취소해 줘' 문자 보내기 알림")은 이 판단에 쓰지 않지만, 문장 전체를 따옴표로 감싼 취소 부탁은 등록하지 않습니다. "내일 오전 10시 반 알림 꺼 줘", "… 알림 빼 줘"처럼 끄는 말로 끝나는 문장은 새 알림으로 등록하지 않습니다. 분류가 취소로 맞게 본 "2번 알림 꺼 주라"는 대상을 "2번"으로 읽습니다. "내일 3시 회의 알림", "내일 저녁 8시 알림 세탁기 빨래 빼"처럼 동사 없이 말한 등록은 그대로 받습니다.
  - 취소는 "취소", "삭제", "지워" 바로 뒤에 부탁하는 말이 오거나 문장이 끝날 때만 합니다. "취소 예정", "취소는 노노", "취소 필요 없음", "지난주에 취소시킴"처럼 다른 말이 이어지면 취소하지 않습니다. 그래서 "주문 취소 확인 알림 꺼 줘"처럼 제목에 취소 말이 들고 다른 동사로 부탁하면 AI가 답합니다.
  - 등록도 "등록 예정", "등록은 노노", "설정 필요 없음"과 시각보다 앞에 말한 조건("날이 추우면 내일 9시 … 등록해 줘")에는 하지 않습니다. "6시에 퇴근하면 운동 가기 알림"처럼 시각 뒤에 오는 조건이나 "…라고 알려 줘"처럼 알림 내용에 든 조건은 그대로 등록합니다. `/schedule` 명령은 이 등록 보류 규칙을 적용하지 않습니다.
  - 취소 완료 메시지에는 "되돌리기" 버튼이 붙습니다. 취소를 요청한 사람만 누를 수 있고, 시각이 지나지 않은 알림만 되살립니다. 취소한 기록은 30일 동안 남습니다.

## 프라나 AI 동작

- 허용된 채팅과 사용자에서만 동작합니다.
- 개인 채팅에서는 Telegram draft 상태 표시를 우선 사용하고, 불가하면 typing 으로 폴백합니다.
- 그룹에서는 프라나 응답에 달린 답장을 같은 대화 체인으로 이어받습니다.
- "프라나야", "프라나야!"처럼 이름만 부르거나 이름만 써서 답장하면 AI가 대화로 답하고, 할 일과 일정은 바꾸지 않습니다. 이름 바로 뒤에 붙은 쉼표, 마침표, 느낌표, 물결표, 말줄임표, 콜론, 줄표(전각 기호 포함)와 띄어 쓴 쉼표는 빼고 질문으로 읽습니다. 띄어 쓴 콜론과 줄표는 뒤에 공백이 올 때만 뺍니다. ".env", "-3도", ":D"처럼 띄어 쓴 뒤 단어에 붙은 기호는 그대로 둡니다.
- 그룹에서 할 일을 다루면(/todo 또는 "프라나야 할 일 보여줘" 같은 말) 목록은 개인 대화로 보내고, 그룹에는 처리 결과만 남깁니다. 봇과 개인 대화를 시작하지 않았다면 먼저 시작해 달라고 안내하고, 이미 처리된 변경은 "등록 완료." 같은 결과 줄로만 알립니다. 항목 내용과 목록은 그룹에 보내지 않습니다.
- 말로 할 일을 지우거나 완료하거나 바꿀 때는 항목이 정확한 이름(띄어쓰기와 끝의 "하기"는 무시)이나 번호로 하나만 정해질 때만 실행합니다. 일부 이름만 말했거나 여러 항목에 걸리면, 또는 번호가 "1번 버스 타기"나 "마지막 점검"처럼 숫자나 순서 말로 시작하는 항목 이름과 겹치면 번호 목록과 함께 다시 묻습니다. 다시 묻는 메시지에 답할 때는 "3번 삭제해줘"처럼 숫자 번호와 작업을 함께 말해야 하며, "첫 번째"나 "응"으로는 처리하지 않습니다. 이 답의 숫자는 목록 번호로만 읽으므로 번호로 시작하는 이름과 겹쳐도 다시 묻지 않습니다. "지워줭~", "삭제 ㄱㄱ", "완료했당", "세차만 삭제해줘"처럼 끝맺음이 달라도 이름이 정확하면 처리합니다.
- 이름 바꾸기는 "할 일 2번을 두유 사기로 바꿔줘"처럼 바꿀 항목 뒤에 을/를·은/는·에서가 있고 새 내용 뒤에 "로"가 있을 때만 합니다. "금요일까지", "마감 금요일", "2029년까지", "2030년 초", "다음 달 5일", "2028-12-01", "사흘 뒤", "보름 후", "주말 전까지", "말일까지", "다음 주 내", "오후 중", "네 시 반까지", "토요일전까지", "내일중으로", "상태 완료"처럼 날짜·시각·기간·상태·순서만 담긴 새 내용은 받지 않지만, "시간 관리 책 읽기", "2029년 계획 세우기", "사무실 이전"처럼 그런 말로 시작하거나 끝날 뿐인 이름은 받습니다. "2번에서 실리콘을 타일로 바꿔줘"처럼 이름 일부만 바꾸는 말은 이름 전체를 덮어쓰지 않고 다시 묻습니다.
- 완료는 "할 일 빨래 완료", "할 일 빨래는 다 했어"처럼 항목 이름 바로 뒤에 완료·했어·끝냈어·체크 같은 말이 올 때만 처리합니다. 이름과 완료 말 사이에 다른 말이 있거나("할 일 빨래 이따 완료해줘") 항목을 둘 이상 말하면 다시 묻습니다. 봇이 보낸 할 일 목록이나 확인 질문에 남은 항목이 하나뿐이면 이름 없이 "다 했어", "응 끝냈어"라고만 답해도 그 항목을 완료합니다. 답장 앞의 "네", "응"은 대답으로 보고 떼지만, "네 컷 만화 그리기 끝냈어"처럼 남은 항목 이름이 그 말로 시작하면 이름으로 읽습니다. 추가·삭제 결과 메시지에 단 답은 예외이고, "잘했어", "수고했어" 같은 맞장구에는 AI가 대화로 답합니다.
- 계획, 조건, 다른 사람 이야기, 진행 중이거나 질문인 문장은 바꾸지 않습니다. 이름 바꾸기와 추가도 같아서 "바꾸려고 했는데 그냥 둘게", "나중에 추가할게", "추가해?"에는 실행하지 않습니다. "바꿔줘. 이사 가서 바꾸려고"처럼 명령 뒤에 붙은 이유는 실행을 막지 않습니다. "추가해줄래?", "삭제해 줄 수 있어?", "완료해 주실 수 있나요?"처럼 부탁하는 물음은 처리합니다. "내 할 일에 세탁기 청소 추가해줘", "할 일에도 세차 추가해줘"는 "세탁기 청소", "세차"로 등록합니다. "할 일에 이따가 책장 정리 추가할게"처럼 "이따가", "나중에", "나중엔", "좀 이따", "있다가", "다음에", "다음번에", "담에"로 시작하는 계획 문장은 등록하지 않습니다. "저거 내 할 일에도 추가해줘", "방금 그거 할 일에 추가해줘", "요거", "걔도", "얘네", "그것들 몽땅"처럼 추가할 내용이 가리키는 말뿐이거나, "금요일까지"처럼 날짜만 담겼거나, 내용 중간에 "할 일에"가 섞이면 등록하지 않습니다.
- "할 일" 같은 말이 없는 문장은 분류 모델이 할 일 작업으로 판단했을 때만 처리합니다. 봇이 보낸 할 일 목록이나 확인 질문에 단 답장은 예외입니다. 다른 사람 글에 단 답장에서는 그 글의 체크 목록을 봇 목록으로 읽지 않습니다.
- 부정·취소·제외·되돌리기("삭제하지 마", "완료 취소해줘", "X 빼고", "X 대신")가 담긴 요청이나 한 문장에 작업이 둘인 요청("2번을 두유 사기로 바꿔줘 그리고 3번 삭제해줘")은 아무것도 바꾸지 않습니다.
- 이미지가 있으면 planabrain 쪽에서 직접 멀티모달 입력으로 처리합니다.
- 최신 정보가 필요하면 Ollama 웹 검색 결과를 답변 전에 미리 넣고, 확인한 출처만 붙입니다.
- `프라나야` 호출이나 프라나 답장이 들어온 턴에 링크가 보이면 모델에게 `web_fetch` 도구를 줍니다. 정리해 달라는 말이 없어도 답하는 데 페이지 내용이 필요하다고 모델이 판단하면 읽고, 무관한 질문이면 읽지 않습니다. 링크가 보이지 않는 턴과 부르지 않은 메시지에는 쓰지 않습니다.
- `web_fetch`가 읽을 수 있는 주소는 현재 메시지, 답장한 사람 글, 검색 결과, 요청자 본인의 이전 메시지, 이전 턴에 실제로 읽은 페이지의 주소와 완전히 같은 것뿐입니다. 웹페이지에 적힌 주소, 모델이 답변에 쓴 주소, 다른 사람의 이전 턴에 나온 주소는 읽지 않아, 페이지 속 지시로 기억이나 비밀값을 주소에 담아 보낼 수 없습니다. 어떤 링크를 어떤 순서로 읽는지로 새는 턴당 약 20비트는 이 방식으로 없앨 수 없습니다.
- 한 턴에 호출 묶음 3번, 링크 8개까지 읽으며 본문은 `PLANABRAIN_WEB_FETCH_MAX_TOTAL_CHARS` 안에서 나눕니다. 한 응답에 호출이 8개를 넘으면 읽지 않고 답하게 합니다. 한국어 페이지는 답변 내용과 겹칠 때만 출처로 붙고, 글자로 비교할 수 없는 외국어 페이지는 읽으면 출처로 붙습니다.
- 내부 네트워크 주소, 비표준 포트, 과도한 응답, 바이너리 콘텐츠와 위험한 리디렉션은 차단합니다.
- 응답이 길이 제한으로 끊기면 자동으로 이어서 받아 한 번 더 합칩니다.
- 최종 텔레그램 전송 전에는 1024토큰 기준으로 한 번 더 정리해 문장 중간 출처 삽입과 과도한 장문 응답을 줄입니다.
- 내부 메타 문장이나 reasoning 누출은 후처리에서 제거합니다.
- 선생님이 먼저 연 친밀 장면은 같은 수위로 이어가고, 모델이 거절하면 한 번 더 시도합니다.

## 모델 연결

### Codex gateway (주 모델과 보조 모델)

- 필수: `CODEX_GATEWAY_API_KEY`, `PLANABRAIN_CODEX_BASE_URL` (또는 `CODEX_GATEWAY_BASE_URL`)
- 기본 모델: `gpt-6-astra` (`PLANABRAIN_CODEX_MODEL`로 변경)
- 자체 호스팅 codex-gateway의 Responses API(`POST /responses`)를 스트리밍으로 호출합니다. 게이트웨이 규칙에 맞춰 `store: false`, `stream: true`, 배열 `input`을 보내고 `max_output_tokens`, `temperature`는 보내지 않습니다.
- 시스템 프롬프트는 `instructions`로 보냅니다. 비어 있으면 게이트웨이가 코딩 에이전트용 지시문을 넣으므로 항상 채웁니다.
- 생각 모드 `off`와 `minimal`은 `reasoning.effort: low`로 보냅니다. `default`면 모델 기본값을 씁니다.
- `PLANABRAIN_CODEX_FAST=1`이면 답변 호출에 `service_tier: "priority"`를 붙여 fast 모드로 보냅니다. Codex 사용량을 표준의 2.5배 쓰므로 검색어 재작성, 전달문 재작성, 기억 작성 같은 보조 호출에는 붙이지 않습니다.
- 이미지 입력은 `input_image` data URL로 보냅니다.
- `PLANABRAIN_AI_PROVIDER`를 비우거나 `codex`로 두면 이 게이트웨이를 씁니다.
- 권장 타임아웃: `PLANABRAIN_HTTP_TIMEOUT_MS=180000`

### Claude API (platform.claude.com)

- `PLANABRAIN_AI_PROVIDER=anthropic`(또는 `claude`)과 `ANTHROPIC_API_KEY`로 켭니다. 이때 codex 설정은 읽지 않습니다.
- 기본 모델: 주 모델 `claude-opus-5-5`(`PLANABRAIN_ANTHROPIC_MODEL`), 보조 모델 `claude-haiku-5-5`(`PLANABRAIN_ANTHROPIC_AUX_MODEL`). 판단, 검색어 재작성, 전달문 재작성, 기억 작성은 보조 모델로 합니다.
- Messages API(`POST https://api.anthropic.com/v1/messages`)를 `anthropic-version: 2023-06-01`로 부릅니다. 시스템 프롬프트에는 프롬프트 캐시를 걸고, 이미지는 base64 블록으로 텍스트 앞에 붙입니다.
- 생각 모드는 `output_config.effort`로 보냅니다. `off`와 `minimal`은 `low`, `default`면 모델 기본값입니다. Claude 5 모델이 거부하는 `temperature`, `top_p`, `thinking.type: enabled`는 보내지 않습니다.
- 429, 500대, 529 응답은 최대 2번 다시 시도합니다. 본문 없이 `refusal`로 끝나면 차단된 응답으로 처리합니다.

### 웹 검색 (Ollama)

- codex에는 검색 도구가 없어서, 시의성 질문이면 Ollama 웹 검색 결과를 답변 전에 미리 넣습니다.
- 필수: `PLANABRAIN_OLLAMA_ENABLE_WEB_SEARCH=1`, `OLLAMA_API_KEY` 또는 `OLLAMA_API_KEYS`
- 키가 없거나 검색이 실패하거나 결과가 없으면 고정 안내문을 보내지 않고, 모델이 아는 범위에서 답하면서 최신 정보는 확인하지 못했다고 밝힙니다. 예보 범위를 벗어난 날씨 질문만 예외로 고정 안내문("확인 불가")을 보냅니다.

### 웹 검색 (Claude 내장)

- `PLANABRAIN_AI_PROVIDER=anthropic`이면 기본으로 켜지고, `PLANABRAIN_ANTHROPIC_WEB_SEARCH=0`으로 끕니다. Anthropic Console에서 조직의 웹 검색이 켜져 있어야 합니다.
- 켜면 답변을 만드는 호출에만 Anthropic 서버 도구 `web_search_20250305`(한 턴에 최대 3회)를 붙이고, 검색할지와 검색어는 모델이 정합니다. 질의 재작성, 판단, 전달문 재작성 같은 보조 호출에는 붙이지 않습니다.
- 켜진 턴은 Ollama 선검색과 `출처번호` 줄을 쓰지 않고, 모델이 인용한 출처만 앱이 검증해 붙입니다. 가격과 시세는 원화 자료를 먼저 찾게 합니다. 인사 같은 단순 대화와 성인 대화 턴은 기존 방식 그대로입니다.
- 검색 1,000회당 10달러에 결과 토큰 비용이 듭니다. 검색 횟수와 오류 코드는 로그의 `서버 검색 횟수=` 줄에 남습니다.
- Anthropic이 웹 검색 도구를 거절하면(400에 web search 언급) 그 요청만 검색 없이 한 번 다시 보내고 로그에 남깁니다. 검색 결과 페이지는 같은 턴에 `web_fetch`로 읽을 수 없습니다.

### 웹 검색 (OpenRouter 내장)

- `PLANABRAIN_AI_PROVIDER=openrouter`이면 `OPENROUTER_API_KEY`로 기본 켜지고, `PLANABRAIN_OPENROUTER_WEB_SEARCH=0`으로 끕니다.
- 켜면 답변을 만드는 호출에만 OpenRouter 서버 도구 `openrouter:web_search`(`engine: "auto"`, 검색당 최대 5건, 턴 합계 최대 15건)를 붙이고, 검색할지와 검색어는 모델이 정합니다. 보조 호출이나 단순 인사, 친밀 대화 턴에는 붙이지 않습니다.
- 켜진 턴은 Ollama 선검색과 `출처번호` 줄을 쓰지 않고, 응답 `annotations`의 `url_citation` 출처를 검증해 붙입니다.
- `engine: "auto"`는 제공자 기본 검색을 우선 사용하고, 지원하지 않는 모델에서는 OpenRouter 기본 검색 엔진(Exa 등)으로 검색하며 엔진별 추가 요금이 듭니다.
- 모델이나 엔드포인트가 웹 검색 도구를 거절하면(HTTP 400 또는 404) 그 요청만 검색 도구 없이 한 번 다시 보내고 로그에 남깁니다.

### OpenRouter

- `PLANABRAIN_AI_PROVIDER=openrouter`와 `OPENROUTER_API_KEY`로 켭니다.
- 기본 모델은 `anthropic/claude-sonnet-4.6`(`PLANABRAIN_OPENROUTER_MODEL`)이며, 보조 호출 모델은 `PLANABRAIN_OPENROUTER_AUX_MODEL`(비우면 주 모델 사용), 기본 주소는 `https://openrouter.ai/api/v1`(`PLANABRAIN_OPENROUTER_BASE_URL`)입니다.
- 사고 수준(`PLANABRAIN_CHAT_THINKING_MODE`)은 `default`, `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`를 지원하며, 대시보드에서 OpenRouter를 고르면 모델 목록 검색과 선택한 모델의 지원 `effort` 단계를 자동으로 불러옵니다.
- 추론이 필수인 모델이 `off`를 거절하면(HTTP 400) 해당 요청만 `reasoning` 설정을 빼고 한 번 다시 시도합니다.

### 판단 모델 (OpenRouter Jev)

- 턴 판단(할 일과 일정 경로, 최신 정보 필요 여부, 후속 질문, 인사, 기억 관련성)과 기억 저장 판단을 한 번의 호출로 처리합니다.
- `OPENROUTER_API_KEY`(또는 `PLANABRAIN_DECISION_API_KEY`)가 있으면 `PLANABRAIN_DECISION_PROVIDER`를 비워 두어도 Jev가 판단합니다. 키가 없으면 선택한 provider의 보조 모델(codex, Claude, OpenRouter)이 같은 형식으로 판단하고, `off`로 두면 규칙 판단만 씁니다.

```bash
CODEX_GATEWAY_API_KEY=cg_YOUR_KEY_HERE
PLANABRAIN_CODEX_BASE_URL=http://192.168.0.9:8080/v1
PLANABRAIN_CODEX_MODEL=gpt-6-astra
PLANABRAIN_HTTP_TIMEOUT_MS=180000
PLANABRAIN_OLLAMA_ENABLE_WEB_SEARCH=1
OLLAMA_API_KEY=YOUR_OLLAMA_API_KEY_HERE
PLANABRAIN_DECISION_PROVIDER=jev
OPENROUTER_API_KEY=YOUR_OPENROUTER_API_KEY_HERE
```

## 주요 환경변수

### 공통

- `TELEGRAM_API_TOKEN`
- `PLANABRAIN_ENABLED`
- `PLANABRAIN_AI_PROVIDER` (`codex` 기본, `anthropic`, `openrouter`)
- `CODEX_GATEWAY_API_KEY`, `PLANABRAIN_CODEX_BASE_URL`, `PLANABRAIN_CODEX_MODEL`
- `ANTHROPIC_API_KEY`, `PLANABRAIN_ANTHROPIC_MODEL`, `PLANABRAIN_ANTHROPIC_AUX_MODEL`
- `OPENROUTER_API_KEY`, `PLANABRAIN_OPENROUTER_MODEL`, `PLANABRAIN_OPENROUTER_AUX_MODEL`, `PLANABRAIN_OPENROUTER_BASE_URL`
- `PLANABRAIN_DELIVERY_MAX_OUTPUT_TOKENS` (양의 정수, 0이나 `false`나 빈 값이면 기본 1024. 끄려면 `PLANABRAIN_DELIVERY_REWRITE_ENABLED`)
- `PLANABRAIN_DELIVERY_REWRITE_ENABLED`
- `PLANABRAIN_CHAT_THINKING_MODE`
- `PLANABRAIN_SYSTEM_PROMPT`
- `PLANABRAIN_PERSONA_PROFILE` (`live` 기본, `original`은 말투 본문만 동결한 백업)
- `PLANABRAIN_INTIMACY_ENABLED`
- `PLANABRAIN_INTIMACY_FALLBACK_MODEL`
- `PLANABRAIN_CONTINUOUS_CHAT` (기본 0, 1이면 지난 대화를 정리된 형태로 매번 다시 보냄)
- `PLANABRAIN_SEARCH_QUERY_REWRITE` (기본 1, 시의성 질문의 검색어를 모델이 다시 작성)
- `PLANABRAIN_AUX_MODEL` (검색어 재작성, 전달문 재작성, 기억 작성 같은 보조 호출에 쓸 codex 모델, 비우면 주 모델 사용)
- `PLANABRAIN_DATA_DIR` (planabrain 데이터 루트, 기본값은 저장소 루트이며 `.planabrain/*` 상대 경로의 기준)
- `PLANABOT_PLANABRAIN_SERVER` (기본 1, planabrain 상주 서버 사용 여부)
- `PLANABRAIN_SERVER_PORT` (기본 0, 상주 서버가 쓸 루프백 포트이며 0이면 자동 선택)
- `PLANABRAIN_HTTP_TIMEOUT_MS` (전역 HTTP 타임아웃, 기본 60000. codex는 180000 권장. 0이면 요청별 타임아웃 없음, 음수나 숫자가 아닌 값은 기본값)
- `PLANABRAIN_WEB_FETCH_ENABLED`
- `PLANABRAIN_WEB_FETCH_TIMEOUT_MS` (1000-30000), `PLANABRAIN_WEB_FETCH_MAX_BYTES` (1024-5000000), `PLANABRAIN_WEB_FETCH_MAX_CHARS` (500-50000), `PLANABRAIN_WEB_FETCH_MAX_TOTAL_CHARS` (500-100000). 범위를 벗어난 값은 읽기 기능이 켜져 있을 때만 오류이고, 꺼져 있으면 무시합니다
- `PLANABRAIN_ALLOWED_CHAT_IDS` (그룹은 이 목록에 있는 채팅에서만 응답. 개인 채팅 ID를 넣으면 `PLANABRAIN_ALLOWED_USER_IDS`와 관계없이 허용)
- `PLANABRAIN_ALLOWED_USER_IDS` (개인 채팅 허용 사용자. 비우면 모든 개인 채팅 허용)

- 프라나 응답에 GFM 표(`| 열 |`), 제목, 목록, 코드 블록, 굵게 같은 마크다운이 포함되거나 4,000자를 넘으면 Telegram Bot API `sendRichMessage`(`rich_message.markdown`, 최대 32,000자)로 전송하고, 실패하면 기존 `sendMessage`(HTML·평문)로 자동 대체합니다.
- 일반 대화와 짧은 평문 답변은 기존 `sendMessage`를 유지합니다.

### 웹 검색과 판단 모델

- `PLANABRAIN_OLLAMA_ENABLE_WEB_SEARCH`, `OLLAMA_API_KEY`, `OLLAMA_API_KEYS`, `PLANABRAIN_OLLAMA_SEARCH_HOST`, `PLANABRAIN_OLLAMA_WEB_SEARCH_MAX_RESULTS`, `PLANABRAIN_ANTHROPIC_WEB_SEARCH`, `PLANABRAIN_OPENROUTER_WEB_SEARCH`
- `PLANABRAIN_DECISION_PROVIDER`, `OPENROUTER_API_KEY`, `PLANABRAIN_DECISION_API_KEY`, `PLANABRAIN_DECISION_BASE_URL`, `PLANABRAIN_DECISION_MODEL`, `PLANABRAIN_DECISION_TIMEOUT_MS`, `PLANABRAIN_DECISION_CODEX_TIMEOUT_MS`

### 장기 메모리

- 대화 기록과 장기 기억은 `PLANABRAIN_MEMORY_DB_PATH`(기본 `.planabrain/memory.sqlite`) 한 파일에 저장합니다.
- 답변을 보낸 뒤 판단 모델이 기억할 내용이 있는지 먼저 확인하고, 있으면 보조 모델이 기억을 추가, 수정, 삭제합니다. 이 작업은 백그라운드에서 돌아서 다음 대화를 막지 않습니다.
- 다음 질문을 받으면 호칭과 응답 형식 선호는 항상 넣고, 나머지 기억은 턴 판단 호출에서 관련 있다고 판단된 것만 넣습니다. 판단 모델이 꺼져 있으면 낱말 겹침으로 고릅니다. 봇의 기본 말투·페르소나 변경이나 대화방 전체 규칙은 기억으로 저장하지 않습니다.
- 모든 기억과 그룹 대화 기록은 사용자별로 격리됩니다. DM에서 알게 된 기억은 DM에서만 씁니다. 그룹에서 알게 된 기억은 해당 사용자의 같은 그룹과 본인 DM에서만 쓰며, 다른 그룹원에게 공유되지 않습니다.
- `/memory`로 이 대화방에서 쓰는 본인 기억을 번호와 함께 보고, `/forget 번호`로 하나씩 지우거나 `/memoryreset`으로 본인 기억과 대화 기록을 모두 초기화합니다.

설정:

- `PLANABOT_LOCAL_MEMORY_ENABLED`
- `PLANABOT_LOCAL_MEMORY_TOKEN_BUDGET`
- `PLANABRAIN_MEMORY_DB_PATH`
- `PLANABRAIN_MEMORY_MAX_TURNS`
- `PLANABRAIN_MEMORY_CONVERSATION_TTL_DAYS`
- `PLANABRAIN_MEMORY_MAX_ITEMS`
- `PLANABRAIN_MEMORY_WRITER_ENABLED`

관리 CLI:

```bash
cd planabrain
node dist/cli/index.js memory-list <userId> <chatScope>
node dist/cli/index.js memory-forget <userId> <chatScope> <memoryId>
node dist/cli/index.js memory-reset-user <userId>
node dist/cli/index.js memory-reset-all
```

### 토큰 측정

- `PLANABOT_TOKEN_MODEL`
- `PLANABOT_TOKEN_LIMIT`
- `PLANABOT_TOKEN_ESTIMATE_MULTIPLIER`

## 설정 대시보드

헬스체크 포트(`HEALTH_PORT`, 기본 8080)의 `/` 경로에서 설정 대시보드가 열립니다. `PLANABOT_DASHBOARD_ENABLED=0`이면 꺼집니다.

Dokploy 배포(`docker-compose.dokploy.yml`)는 컨테이너 8080을 서버의 18080 포트로 공개하므로, 서버와 같은 로컬망에서 `http://<서버 로컬 IP>:18080/`으로 접속합니다. Docker가 공개한 포트는 ufw를 거치지 않으니 공유기에서 18080을 포워딩하거나 DMZ를 켜지 마십시오.

대시보드는 요청의 `Host` 값이 IP 주소(IPv6는 대괄호 형식)나 `localhost`가 아니면 403으로 거부합니다. 방문한 웹 페이지가 DNS를 바꿔 내 브라우저로 대시보드 로그인 창구를 두드리는 공격을 막기 위해서입니다. 도메인이나 프록시 주소로 열려면 `PLANABOT_DASHBOARD_ALLOWED_HOSTS`에 호스트 이름을 쉼표로 적습니다(포트 제외, 대소문자 무시, 이름 전체가 같아야 함). 이 값은 env에서만 바꿀 수 있고 대시보드에서는 보여 주기만 합니다. 거부되면 봇 로그에 거부된 `Host` 값과 이 키 이름이 남습니다. `/health`에는 적용되지 않습니다.

화면은 `dashboard/`의 React(TypeScript), shadcn/ui, Tailwind CSS 앱이고, 봇은 빌드 결과(`PLANABOT_DASHBOARD_DIR`, 기본 `dashboard/dist`)를 그대로 서빙합니다. Docker 이미지는 빌드 단계에서 함께 만듭니다.

```bash
cd dashboard
npm ci
npm run build      # dashboard/dist 생성, 봇을 띄우면 / 에서 열림
npm run dev        # 화면 개발용, /api 요청은 127.0.0.1:8080 으로 넘김
```

### 비밀번호

1. 비밀번호가 없으면 봇이 시작할 때 로그에 설정 코드를 남깁니다. `docker logs planabot 2>&1 | grep "설정 코드"`로 찾습니다.
2. 첫 접속 화면에서 설정 코드와 새 비밀번호(8자 이상)를 입력합니다. 설정 코드는 URL을 먼저 연 다른 사람이 비밀번호를 가로채지 못하게 막는 용도입니다.
3. 설정을 마치면 복구 코드가 한 번만 표시됩니다. 비밀번호 관리자 같은 곳에 보관하십시오.

비밀번호를 잊었을 때는 두 가지 방법이 있습니다.

- 로그인 화면의 "비밀번호를 잊으셨습니까?"에서 복구 코드와 새 비밀번호를 입력합니다. 복구 코드는 한 번 쓰면 새 코드로 바뀝니다.
- 복구 코드도 없으면 서버에서 아래 명령을 실행합니다. 비밀번호와 모든 로그인 세션이 지워지고 새 설정 코드가 출력되므로, 그 코드로 처음처럼 다시 설정합니다. 로컬에서는 `cargo run -- dashboard-reset-password`입니다.

```bash
docker exec -u planabot planabot planabot dashboard-reset-password
```

컨테이너 안의 봇은 root가 아닌 `planabot` 사용자로 돌기 때문에, 관리 명령도 `-u planabot`으로 실행해야 봇이 바뀐 파일을 바로 읽을 수 있습니다.

로그인한 뒤에는 사이드바 아래 계정 메뉴에서 비밀번호 변경과 복구 코드 재발급을 할 수 있습니다. 비밀번호를 바꾸면 다른 기기의 로그인은 모두 끊깁니다.

비밀번호, 복구 코드, 설정 코드는 PBKDF2-SHA256(비밀번호는 600,000회)으로 해시해 `.planabot/dashboard-auth.json`(권한 600)에만 남깁니다. 같은 접속 주소에서 로그인, 설정, 복구를 합쳐 5번 연속 실패하면 그 주소만 10분 동안 막습니다. 비밀번호 확인은 한 번에 하나씩만 합니다. 로그인 세션은 12시간 유지되고 재시작해도 살아 있습니다.

인증 파일이나 설정 파일을 읽지 못하거나 해석하지 못하면 빈 값으로 보지 않고 오류로 멈추며, 그 파일을 덮어쓰지 않습니다. 인증 파일이 깨지면 누구도 첫 설정을 할 수 없고 화면에 오류가 보입니다. 위의 초기화 명령은 깨진 파일을 `dashboard-auth.json.corrupt-<시각>`으로 따로 보관한 뒤 새로 시작합니다. 설정 파일(`dashboard.json`)이 깨지면 봇은 env 값으로 시작하고, 저장과 되돌리기와 env 가져오기는 503으로 거부됩니다. 파일을 고치거나 지운 뒤 다시 시도하십시오.

### 설정 값

- 왼쪽 사이드바에서 봇, planabrain, 제공자(Codex 게이트웨이, Claude API, 웹 검색, 판단 모델), 시스템 분류를 오가며 값을 바꿉니다. `⌘K` 또는 `/`로 설정 검색, `⌘S`/`Ctrl+S`로 저장합니다.
- 저장한 값은 `PLANABOT_DASHBOARD_STATE_PATH`(기본 `.planabot/dashboard.json`, 권한 600)에 남고, 프로세스가 시작할 때 `.env`와 컨테이너 env보다 먼저 적용됩니다. 되돌리기 버튼을 누르면 대시보드 값을 지우고 env 값으로 돌아갑니다.
- 실행 중인 프로세스에는 바로 반영되지 않습니다. 사이드바의 재시작 버튼을 누르면 새 요청을 멈추고, 진행 중인 AI 답변과 공지 앨범 전달이 끝날 때까지 종료를 시작한 때부터 최대 190초 기다리고, 이어서 planabrain이 기억 저장을 마칠 때까지 최대 20초 더 기다린 뒤 종료됩니다. 종료하는 동안 통신 오류가 나도 이 대기는 끝까지 마칩니다. 느린 명령이 쌓여 더 오래 걸리거나 225초 감시로 끝나는 경우는 아래 "운영 배포 (Dokploy)" 절에 적어 두었습니다. 컨테이너 재시작 정책(`restart: unless-stopped`)으로 다시 올라오면서 적용되고, 15분 안에 다시 켜지면 재시작하는 동안 온 메시지도 처리합니다. 대시보드는 서버가 알려 주는 부팅 시각이 바뀌어야 재시작 완료로 표시하고, 적용을 기다리는 변경이 없으면 다시 재시작하지 않습니다. 로컬 `cargo run`에서는 직접 다시 실행해야 합니다.
- API 키와 토큰은 화면과 API 응답에 끝 4자리만 보이며 원문은 돌려주지 않습니다.
- 개요 화면의 가져오기 버튼은 env에만 있는 값을 골라 대시보드 저장 파일로 복사합니다. 값은 서버가 자기 env에서 직접 옮기고 브라우저로는 보내지 않습니다. 실행 중인 값과 같으므로 재시작할 필요가 없고, 옮긴 뒤에는 Dokploy 환경 변수에서 지워도 됩니다. 다만 env 전용 값(봇 토큰, 헬스체크 비밀값 등)은 가져오지 않으므로 Dokploy에 남겨 두어야 합니다. 형식이 맞지 않거나 비어 있는 값은 건너뛰고 건너뛴 키를 알려 줍니다. 저장 파일이 있는 볼륨을 지우면 값도 함께 사라집니다.
- 대시보드보다 먼저 읽히거나 컨테이너 헬스체크·시작 스크립트가 읽는 값(`PLANABOT_DASHBOARD_*`, `HEALTH_PORT`, `HEALTH_SECRET_CORE`, `HIROMI_DOWNLOAD_DIR`)과 실행 파일 경로(`HIROMI_BIN`)는 env 전용으로 보여 주기만 하고 바꿀 수 없습니다. 예전에 대시보드에 저장한 env 전용 값은 "대시보드 값 무시됨"으로 표시되며 지울 수 있습니다. 저장 파일을 직접 고쳐 생긴 잘못된 키도 지울 수 있습니다.
- 채팅 ID 칸(`PLANABOT_ADMIN_CHAT_ID`, `PLANABOT_NOTICE_CHAT_ID` 등)과 허용 목록에는 숫자만 넣습니다. 그룹과 채널 ID처럼 음수도 됩니다.
- 봇 토큰(`TELEGRAM_API_TOKEN`)도 env 전용입니다. 잘못 저장하면 봇과 대시보드가 함께 재시작을 반복해 되돌릴 수 없기 때문입니다. 예전에 대시보드로 옮긴 값은 무시되므로, 토큰은 반드시 Dokploy 환경 변수에 남겨 두십시오.
- AI 서비스 오류 알림은 공지 채널이 아니라 `PLANABOT_ADMIN_CHAT_ID`로 보냅니다. 비워 두면 알림을 보내지 않고 로그에만 남깁니다.
- 목록에 없는 키는 사용자 지정 메뉴에서 추가합니다. `PLANABOT_`, `PLANABRAIN_`, `CODEX_`, `OLLAMA_`, `OPENROUTER_`, `ANTHROPIC_`, `SENDVIS_` 접두사만 허용합니다.
- 공개 도메인에 연결할 때는 반드시 HTTPS 리버스 프록시 뒤에 두십시오. `X-Forwarded-Proto: https`가 오면 쿠키에 `Secure`를 붙입니다.

## 로컬 데이터 경로

- `/.planabot` (공지 전달 위치 `notice_progress.json`, 종료 시각 `shutdown_mark.json`도 여기에 남습니다)
- `/.planabrain`
- `planabrain/.planabrain`

이 경로들은 `.gitignore`에 포함되어 있습니다.

## Docker

### 개발용

```bash
docker compose up --build -d
```

메모리 전체 초기화:

```bash
docker compose exec planabot reset-local-memory
```

root로 실행해도 스크립트가 데이터 폴더(`/app/.planabot`) 소유자 권한으로 바꿔 실행하므로 root 소유 파일이 남지 않습니다. 폴더 소유자가 root이면 초기화하지 않고 안내를 출력합니다.

빌드에 쓰는 기본 이미지는 두 compose 파일이 다이제스트로 고정해 둔 값을 쓰며, 환경 변수 `PLANABOT_RUST_IMAGE`, `PLANABOT_RUNTIME_IMAGE`, `PLANABOT_NODE_IMAGE`, `PLANABOT_GO_IMAGE`로 바꿀 수 있습니다(각각 Rust 빌드, 실행, planabrain과 대시보드 빌드, hiromi 빌드 이미지). 바꾸지 않으면 `Dockerfile`의 기본값과 같은 이미지입니다.

## 운영 배포 (Dokploy)

운영 서버는 Dokploy에서 소스를 직접 빌드하는 빌드-온-푸시 방식을 사용합니다.

### Dokploy 설정

- 서비스 타입: Docker Compose
- Repository: `planabot`, Branch: `main`
- Compose Path: `./docker-compose.dokploy.yml`
- Trigger Type: On Push
- Environment: `.env`의 모든 키를 입력 (Dokploy가 `.env`로 주입)

`docker-compose.dokploy.yml`은 명명 볼륨으로 상태와 메모리를 영속화합니다.

- `planabot-state` → `/app/.planabot`
- `planabrain-data` → `/app/.planabrain` (로컬 메모리 sqlite, 대화 메모리)

`main`에 push하면 Dokploy가 Dockerfile로 빌드 후 재배포합니다. Rust 빌드는 메모리를 많이 사용하므로 호스트 RAM 2GB 이상을 권장합니다.

봇은 SIGINT와 SIGTERM을 같은 순서로 처리해 진행 중인 답변과 기억 저장을 마친 뒤 종료합니다. 대기는 종료를 시작한 때부터 최대 190초이고 planabrain 종료에 최대 20초가 더 걸려 보통 약 210초 안에 끝나지만, 사용자별로 이미 쌓여 있던 느린 명령을 처리하느라 더 길어질 수 있습니다. 종료 요청 뒤 225초가 지나도 끝나지 않으면 봇이 스스로 실패 코드로 종료하므로, compose의 `stop_grace_period`는 그보다 긴 240초로 둡니다. 이 값을 줄이면 기억 저장 도중에 강제로 종료될 수 있습니다. 225초 감시로 끝나면 진행 중이던 답변과 기억 저장이 끊기고, 사용자별로 기다리던 명령도 처리되지 않은 채 사라집니다. 업데이트 처리가 끝나기 전이었다면 종료 표시도 남지 않아 재시작하는 동안 온 메시지를 처리하지 않습니다. 대시보드 재시작과 자정 재시동 때는 컨테이너 재시작 정책으로 다시 올라오고, 재배포 때는 새 컨테이너가 뜹니다. `docker stop`으로 멈춘 경우에는 그대로 멈춰 있습니다.

운영 컨테이너에서 메모리 전체 초기화:

```bash
docker exec -u planabot planabot reset-local-memory
```

## 릴리즈

1. 버전을 올립니다 (`Cargo.toml`, `Cargo.lock`, `planabrain/package.json`, `planabrain/package-lock.json`, `dashboard/package.json`, `dashboard/package-lock.json`).
2. 커밋 후 `main`에 push합니다.
3. Dokploy가 자동으로 빌드·배포합니다.

`v*` 태그를 push하면 GitHub Actions가 변경 로그 기반 GitHub Release를 생성합니다.

## 체크리스트

릴리즈 전 권장 검증:

```bash
cargo fmt --check
cargo clippy -- -D warnings
cargo test
cd planabrain && npm run typecheck && npm run build
```

## 현재 릴리즈 기준 변경 포인트

- 그룹 대화 답장 체인 맥락 유지
- 이미지 분석을 planabrain 멀티모달 경로로 통합
- codex 게이트웨이와 Claude API 중 하나를 고르는 모델 연결, Ollama 사전 검색
- OpenRouter Jev 판단 모델로 턴 판단과 기억 관련성 판단
- Ollama 다중 API 키 fallback 지원
- 30초 응답 지연 감지
- 내부 메타 응답 누출 필터링
- 응답 잘림 자동 이어쓰기
- `/schedule`, `/timer` 기반 일정/타이머 예약
- Instagram 릴/게시물을 텔레그램 동영상·사진 미리보기로 전송
- Threads 포스트 링크 추적 파라미터 정리
- 구글 공유 링크(share.google)를 실제 주소로 변환
- `/version` 명령으로 현재 실행 버전 확인

## 참고 문서

`docs/`의 아래 문서는 작성 당시의 기록이라 지금 구조와 다를 수 있습니다. 현재 동작은 이 README와 `AGENTS.md`를 기준으로 합니다.

- [아키텍처 개선 계획](docs/architecture-improvement-plan.md)
- [프라나브레인 구조 개선 및 검수 결과](docs/planabrain-architecture-review.md)
- [대화 아키텍처와 프라나 문체 개선](docs/prompt-optimization.md): 평가 기록은 `docs/evaluations/`에 있습니다
