// SY Valuation — vanilla JS SPA
// Routes (재구성 후 5개 페이지):
//   #/dashboard          — 01 DASHBOARD
//   #/sy?q=<>&tab=<>     — 02 기업가치평가(SY)  (tab: single | screener)
//   #/multi?q=<>&tab=<>  — 03 다중모델 평가     (tab: single | screener)
//   #/analysis?q=<>      — 04 종합 분석 (SY + 다중모델 + 추천)
//   #/news               — 05 토픽뉴스
//
// 레거시 라우트 (자동 redirect):
//   #/sy-analysis, #/sy-detail, #/sy-screener  → #/sy
//   #/search, #/undervalued                    → #/multi
//   #/recommend                                → #/analysis

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => Array.from(el.querySelectorAll(sel));

const fmt = {
  krw(n) {
    if (n === null || n === undefined || isNaN(n) || n === 0) return "-";
    return new Intl.NumberFormat("ko-KR").format(Math.round(n)) + "원";
  },
  num(n, d = 2) {
    if (n === null || n === undefined || isNaN(n) || n === 0) return "-";
    return Number(n).toLocaleString("ko-KR", { minimumFractionDigits: 0, maximumFractionDigits: d });
  },
  pct(n, d = 2) {
    if (n === null || n === undefined || isNaN(n)) return "-";
    if (n === 0) return "0.00%";    // 0% 는 의미있는 값
    const v = (Number(n) * 100).toFixed(d);
    return (Number(n) >= 0 ? "+" : "") + v + "%";
  },
  bigKrw(n) {
    if (n === null || n === undefined || isNaN(n) || n === 0) return "-";
    const abs = Math.abs(n);
    if (abs >= 1e12) return (n / 1e12).toFixed(2) + "조원";
    if (abs >= 1e8) return (n / 1e8).toFixed(0) + "억원";
    return new Intl.NumberFormat("ko-KR").format(Math.round(n)) + "원";
  },
  // 글로벌 통화 자동 (USD 등) — current_price + currency 받아서
  price(n, currency) {
    if (n === null || n === undefined || isNaN(n) || n === 0) return "-";
    if (currency && currency !== "KRW") {
      return "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
    }
    return fmt.krw(n);
  },
};

// 기본 타임아웃 5초. 외부 API 의존(평가/추천 등) 호출은 명시적으로 더 길게.
// 5초 안에 응답 없으면 AbortError → 친화적 메시지로 throw.
// 단, SW 캐시(SWR)가 있으면 거의 즉시 반환되므로 첫 콜드 방문에서만 발생.
async function api(path, opts = {}) {
  const timeoutMs = opts.timeout ?? 5000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const fetchOpts = {
    signal: controller.signal,
    ...(path.startsWith("/api/admin/") ? { credentials: "include" } : {}),
  };
  try {
    const res = await fetch(path, fetchOpts);
    if (res.status === 401) throw new Error("인증이 필요합니다. 새로고침해서 비밀번호 입력하세요.");
    if (!res.ok) throw new Error(await res.text());
    return await res.json();
  } catch (e) {
    if (e.name === "AbortError") {
      // 캐시에서라도 가져오기 시도 (SW가 가로채서 stale 응답 반환 가능)
      try {
        const r = await fetch(path, { cache: "force-cache" });
        if (r.ok) {
          const data = await r.json();
          data.__stale = true;
          return data;
        }
      } catch {}
      const sec = Math.round(timeoutMs / 1000);
      throw new Error(`응답이 ${sec}초를 넘었습니다. 백그라운드 갱신 중 — 잠시 후 새로고침해주세요.`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// ---------- Routing ----------
function parseRoute() {
  const hash = location.hash || "#/dashboard";
  const [pathPart, queryPart] = hash.replace(/^#/, "").split("?");
  const params = {};
  if (queryPart) {
    queryPart.split("&").forEach(kv => {
      const [k, v] = kv.split("=");
      params[decodeURIComponent(k)] = decodeURIComponent(v || "");
    });
  }
  return { path: pathPart || "/dashboard", params };
}

function navigate(path, params = {}) {
  const q = Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");
  location.hash = "#" + path + (q ? "?" + q : "");
}

window.addEventListener("hashchange", render);
window.addEventListener("DOMContentLoaded", () => {
  initHeader();
  render();
  // 첫 페이지가 그려진 뒤 idle 시간에 다른 탭 데이터 prefetch — SW 캐시까지 들어가서
  // 사용자가 어떤 메뉴를 눌러도 즉시 화면이 뜸. 실패해도 무시.
  schedulePrefetch();
});

function schedulePrefetch() {
  const urls = [
    "/api/commodities",
    "/api/undervalued?n=10",
    "/api/sy/undervalued?n=10",
    "/api/news/market?n=4",
    "/api/news/topics?n=4",
    "/api/market-news?n=10",
  ];
  const run = () => urls.forEach(u => {
    fetch(u, { credentials: "same-origin" }).catch(() => {});
  });
  if ("requestIdleCallback" in window) {
    requestIdleCallback(run, { timeout: 3000 });
  } else {
    setTimeout(run, 1500);
  }
}

function initHeader() {
  const inp = $("#globalSearch");
  // 검색은 종합 분석 페이지로 (재구성 후 의사결정 종착지)
  attachAutocomplete(inp, (item) => navigate("/analysis", { q: item.ticker }));
  $("#globalSearchBtn").addEventListener("click", () => {
    const q = inp.value.trim();
    if (q) navigate("/analysis", { q });
  });
  inp.addEventListener("keydown", e => {
    if (e.key === "Enter" && !$(".ac-dropdown.active")) {
      const q = inp.value.trim();
      if (q) navigate("/analysis", { q });
    }
  });

  // 로고 클릭 → 01 대시보드
  const brand = $(".brand");
  if (brand) {
    brand.style.cursor = "pointer";
    brand.addEventListener("click", () => navigate("/dashboard"));
  }

  // 헤더 상태바 — 백엔드 응답 없을 때만 경고 표시 (정상 시 종목 수 등은 숨김)
  api("/api/health").then(() => {
    $("#status").textContent = "";
  }).catch(() => {
    $("#status").textContent = "백엔드 응답 없음";
    $("#status").style.color = "var(--neg)";
  });
}

function setActiveNav(route) {
  $$(".nav-item").forEach(el => el.classList.toggle("active", el.dataset.route === route));
  // 모바일 nav 도 동기화 (이미 위에서 다 처리됨)
  // 활성 항목을 좌측으로 자동 스크롤
  const active = $(".topnav .nav-item.active");
  if (active && active.scrollIntoView) {
    try { active.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" }); } catch {}
  }
}

// 레거시 → 신규 라우트 매핑 (북마크 / 외부 링크 호환)
const LEGACY_REDIRECT = {
  "/sy-analysis":  "/sy",
  "/sy-detail":    "/sy",
  "/sy-screener":  { path: "/sy",       extraParams: { tab: "screener" } },
  "/search":       "/multi",
  "/undervalued":  { path: "/multi",    extraParams: { tab: "screener" } },
  "/recommend":    "/analysis",
};

async function render() {
  const { path, params } = parseRoute();
  const root = $("#content");

  // 1) 레거시 라우트 → 신규로 redirect
  for (const [legacy, target] of Object.entries(LEGACY_REDIRECT)) {
    if (path.startsWith(legacy)) {
      const newPath = typeof target === "string" ? target : target.path;
      const newParams = typeof target === "string"
        ? params
        : { ...params, ...target.extraParams };
      return navigate(newPath, newParams);
    }
  }

  // 2) 신규 라우트
  if (path.startsWith("/dashboard")) { setActiveNav("dashboard"); return renderDashboard(root); }
  if (path.startsWith("/sy"))        { setActiveNav("sy");        return renderSyPage(root, params); }
  if (path.startsWith("/multi"))     { setActiveNav("multi");     return renderMultiPage(root, params); }
  if (path.startsWith("/analysis"))  { setActiveNav("analysis");  return renderAnalysisPage(root, params); }
  if (path.startsWith("/news"))      { setActiveNav("news");      return renderNews(root); }
  if (path.startsWith("/sim") && window.renderSimulator) { setActiveNav("sim"); return window.renderSimulator(root, params); }

  // 3) 관리자 페이지 (라우트 변경 없음)
  if (path.startsWith("/analytics")) { setActiveNav("analytics"); return renderAnalytics(root); }

  root.innerHTML = `<div class="error">알 수 없는 페이지: ${path}</div>`;
}

// ─── 새 페이지 컨테이너 (C2 stub — C3~C5 에서 탭/통합 본구현) ──────────

async function renderSyPage(root, params) {
  const tab = params.tab || "single";
  // 탭 헤더 + 콘텐츠 컨테이너
  root.innerHTML = `
    <div class="page-tabs">
      <button class="tab ${tab==='single'?'active':''}" data-tab="single">단일 종목</button>
      <button class="tab ${tab==='screener'?'active':''}" data-tab="screener">TOP10 스크리너</button>
    </div>
    <div id="syTabContent"></div>
  `;
  // 탭 클릭 시 URL 갱신 (tab 파라미터)
  $$('.page-tabs .tab').forEach(btn => {
    btn.addEventListener('click', () => {
      const t = btn.dataset.tab;
      const next = { ...params, tab: t };
      // single 일 땐 tab 파라미터 생략 (깔끔한 URL)
      if (t === 'single') delete next.tab;
      navigate('/sy', next);
    });
  });
  const content = $('#syTabContent');
  if (tab === 'screener') return renderSyScreener(content);
  return renderSyAnalysis(content, params);
}

async function renderMultiPage(root, params) {
  const tab = params.tab || "single";
  root.innerHTML = `
    <div class="page-tabs">
      <button class="tab ${tab==='single'?'active':''}" data-tab="single">단일 종목 (9-모델)</button>
      <button class="tab ${tab==='screener'?'active':''}" data-tab="screener">저평가 TOP10</button>
    </div>
    <div id="multiTabContent"></div>
  `;
  $$('.page-tabs .tab').forEach(btn => {
    btn.addEventListener('click', () => {
      const t = btn.dataset.tab;
      const next = { ...params, tab: t };
      if (t === 'single') delete next.tab;
      navigate('/multi', next);
    });
  });
  const content = $('#multiTabContent');
  if (tab === 'screener') return renderUndervalued(content);
  return renderSearch(content, params);
}

async function renderAnalysisPage(root, params) {
  // 04 종합 분석 — SY 평가법 + 다중모델 평가 + 뉴스 감성 + 의사결정
  // 3개 API 병렬 호출 (sy_evaluate + valuation + recommend)
  const q = params.q || "";
  root.innerHTML = `
    <h1 class="page-title">종합 분석</h1>

    <form id="anaForm" class="page-search">
      <input id="anaInp" type="text" value="${escapeHtml(q)}" placeholder="기업명 또는 종목코드" autocomplete="off">
      <button type="submit">분석</button>
    </form>

    <div id="anaResult"></div>
  `;
  const inp = $("#anaInp");
  attachAutocomplete(inp, (item) => navigate("/analysis", { q: item.ticker }));
  $("#anaForm").addEventListener("submit", e => {
    e.preventDefault();
    const v = inp.value.trim();
    if (v) navigate("/analysis", { q: v });
  });

  if (!q) return;

  const out = $("#anaResult");
  out.innerHTML = `<div class="loading">불러오는 중…</div>`;

  try {
    // 3개 API 병렬 호출 — 어느 하나 실패해도 나머지 표시
    const [syRes, valRes, recRes] = await Promise.allSettled([
      api(`/api/sy/evaluate?q=${encodeURIComponent(q)}`, { timeout: 20000 }),
      api(`/api/valuation?q=${encodeURIComponent(q)}`, { timeout: 20000 }),
      api(`/api/recommend?q=${encodeURIComponent(q)}`, { timeout: 20000 }),
    ]);
    const sy  = syRes.status  === 'fulfilled' ? syRes.value  : null;
    const val = valRes.status === 'fulfilled' ? valRes.value : null;
    const rec = recRes.status === 'fulfilled' ? recRes.value : null;

    if (!sy && !val && !rec) {
      out.innerHTML = `<div class="error">3개 API 모두 응답 실패. 종목을 다시 확인해주세요.</div>`;
      return;
    }
    out.innerHTML = renderAnalysisContent({ sy, val, rec, q });
  } catch (e) {
    out.innerHTML = `<div class="error">${e.message}</div>`;
  }
}

function renderAnalysisContent({ sy, val, rec, q }) {
  // 시안(간결화): 결론(액션·가격대) → SY vs 다중모델 → 시그널 3개 → 사유·리스크(접기).
  const name   = sy?.name   || val?.financials?.name   || q;
  const ticker = sy?.ticker || val?.financials?.ticker || q;
  const price  = sy?.current_price || val?.financials?.current_price || 0;
  const r = rec?.recommendation || null;

  const decision = r ? `
    <div class="card verdict">
      <div class="verdict-head">
        <span class="verdict-action">${escapeHtml(r.action || '-')}</span>
        <span class="verdict-meta">${escapeHtml(r.horizon || '-')} · 신뢰도 ${((r.confidence || 0) * 100).toFixed(0)}%</span>
      </div>
      <div class="verdict-grid">
        <div><span>매수 진입</span><span class="buy">${r.short_term_buy_zone ? fmt.krw(r.short_term_buy_zone) : '-'}</span></div>
        <div><span>목표가</span><span>${r.short_term_sell_zone ? fmt.krw(r.short_term_sell_zone) : '-'}</span></div>
        <div><span>손절가</span><span class="stop">${r.stop_loss ? fmt.krw(r.stop_loss) : '-'}</span></div>
      </div>
    </div>` : `<div class="card muted">의사결정 응답 실패</div>`;

  const modelCard = (label, fair, up, rating) => `
    <div class="card model-card">
      <span class="muted">${label}</span>
      <span class="model-fair">${fair ? fmt.krw(fair) : '-'}</span>
      <div class="model-foot"><span class="${(up || 0) >= 0 ? 'pos' : 'neg'}">${up == null ? '-' : fmt.pct(up)}</span>
        <span class="rating-chip outline">${escapeHtml(rating || '-')}</span></div>
    </div>`;
  const syCard = sy ? modelCard("SY 적정가", sy.fair_price_mid, sy.upside_mid, sy.rating) : `<div class="card muted">SY 응답 실패</div>`;
  const vv = val?.valuation;
  const multiCard = vv ? modelCard("다중모델 적정가", vv.fair_price, vv.upside, vv.rating) : `<div class="card muted">다중모델 응답 실패</div>`;

  let interp = "";
  if (sy && vv) {
    const syMid = sy.enterprise_mid || 0;
    const ms = Object.values(vv.by_model || {}).filter(x => x > 0);
    const multiMid = ms.length ? medianOf(ms) : 0;
    if (syMid > 0 && multiMid > 0) {
      const gap = (multiMid - syMid) / syMid;
      interp = Math.abs(gap) < 0.20 ? "두 모델 일치 — 신뢰도 높음"
             : gap > 0.50 ? "다중모델이 더 낙관적"
             : gap < -0.50 ? "SY가 더 낙관적"
             : "두 모델 격차 보통";
    }
  }

  let signals = "";
  if (r) {
    const sc = r.news_sentiment || 0;
    const label = sc > 0.20 ? "긍정" : sc < -0.20 ? "부정" : "중립";
    const cls = sc > 0.20 ? "pos" : sc < -0.20 ? "neg" : "";
    signals = `
      <div class="card sum-card"><div class="sum-grid">
        <div><span class="muted">뉴스 감성</span><span class="${cls}">${(sc * 100).toFixed(0)} ${label}</span></div>
        <div><span class="muted">변동성</span><span>${r.volatility_pct ? r.volatility_pct.toFixed(1) + '%' : '-'}</span></div>
        <div><span class="muted">호라이즌</span><span>${escapeHtml(r.horizon || '-')}</span></div>
      </div></div>`;
  }

  const folds = r ? `
    <details class="card fold"><summary><span>장기 투자 사유 <span class="muted">${(r.long_term_thesis || []).length}건</span></span></summary>
      ${(r.long_term_thesis || []).length ? `<ul class="thesis">${r.long_term_thesis.map(t => `<li>${escapeHtml(t)}</li>`).join("")}</ul>` : `<div class="muted">없음</div>`}
    </details>
    <details class="card fold"><summary><span>리스크 <span class="muted">${(r.risks || []).length}건</span></span></summary>
      ${(r.risks || []).length ? `<ul class="risk-list">${r.risks.map(t => `<li>${escapeHtml(t)}</li>`).join("")}</ul>` : `<div class="muted">없음</div>`}
    </details>` : "";

  return `
    <div class="stock-head"><h2>${escapeHtml(name)}</h2><span class="muted">${escapeHtml(ticker)} · ${fmt.krw(price)}</span></div>
    ${decision}
    <div class="grid-2 pair">${syCard}${multiCard}</div>
    ${interp ? `<div class="muted interp">${interp}</div>` : ""}
    ${signals}
    ${folds}
  `;
}

// 중앙값 (다중모델 비교용)
function medianOf(arr) {
  if (!arr || !arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m-1] + s[m]) / 2;
}

// ---------- Autocomplete ----------
function attachAutocomplete(input, onSelect) {
  if (!input || input.dataset.acAttached === "1") return;
  input.dataset.acAttached = "1";
  let dropdown = document.createElement("div");
  dropdown.className = "ac-dropdown";
  input.parentNode.style.position = "relative";
  input.parentNode.appendChild(dropdown);

  let timer = null;
  let activeIdx = -1;
  let items = [];

  const close = () => { dropdown.classList.remove("active"); activeIdx = -1; };
  const choose = (i) => {
    if (i < 0 || i >= items.length) return;
    const it = items[i];
    input.value = it.name;
    close();
    if (onSelect) onSelect(it);
  };

  input.addEventListener("input", () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (!q) { close(); return; }
    timer = setTimeout(async () => {
      try {
        items = await api(`/api/search?q=${encodeURIComponent(q)}&limit=10`);
      } catch { items = []; }
      if (!items.length) { close(); return; }
      dropdown.innerHTML = items.map((it, i) => `
        <div class="ac-item" data-i="${i}">
          <div class="ac-name"><strong>${escapeHtml(it.name)}</strong></div>
          <div class="ac-meta">${escapeHtml(it.ticker)} · ${escapeHtml(it.exchange || '')} · ${escapeHtml(it.sector || '')}${it.asset === 'etf' ? ' · ETF' : ''}</div>
        </div>
      `).join("");
      dropdown.classList.add("active");
      activeIdx = -1;
      $$(".ac-item", dropdown).forEach(el => {
        el.addEventListener("mousedown", e => {
          e.preventDefault();
          choose(parseInt(el.dataset.i, 10));
        });
      });
    }, 150);
  });

  input.addEventListener("keydown", e => {
    if (!dropdown.classList.contains("active")) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      activeIdx = Math.min(activeIdx + 1, items.length - 1);
      $$(".ac-item", dropdown).forEach((el, i) => el.classList.toggle("active", i === activeIdx));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      activeIdx = Math.max(activeIdx - 1, 0);
      $$(".ac-item", dropdown).forEach((el, i) => el.classList.toggle("active", i === activeIdx));
    } else if (e.key === "Enter") {
      if (activeIdx >= 0) { e.preventDefault(); choose(activeIdx); }
    } else if (e.key === "Escape") {
      close();
    }
  });

  input.addEventListener("blur", () => setTimeout(close, 150));
}

// KST 변환은 UTC 밀리초에 +9h 더한 뒤 getUTC* 로 읽기만 하면 됨.
// (이전 버전은 KST 브라우저에서 getTimezoneOffset 을 한 번 더 빼는 바람에 +18h 가 적용되는 버그가 있었음.)
function _kst(dateOrTs) {
  const d = dateOrTs instanceof Date ? dateOrTs
    : (dateOrTs == null ? new Date() : new Date(typeof dateOrTs === "number" && dateOrTs < 1e12 ? dateOrTs * 1000 : dateOrTs));
  if (isNaN(d)) return null;
  return new Date(d.getTime() + 9 * 3600 * 1000);
}
function todayKST(dateOrTs) {
  const k = _kst(dateOrTs);
  if (!k) return "";
  const days = ["일", "월", "화", "수", "목", "금", "토"];
  return `${k.getUTCFullYear()}.${String(k.getUTCMonth()+1).padStart(2,'0')}.${String(k.getUTCDate()).padStart(2,'0')} (${days[k.getUTCDay()]})`;
}
function nowKST(dateOrTs) {
  const k = _kst(dateOrTs);
  if (!k) return "";
  return `${String(k.getUTCHours()).padStart(2,'0')}:${String(k.getUTCMinutes()).padStart(2,'0')} KST`;
}
function fmtDateKST(dateStr) {
  // RSS pubDate (예: "Thu, 07 May 2026 16:37:21 GMT") → "05.08 01:37 KST"
  const k = _kst(dateStr);
  if (!k) return dateStr || "";
  return `${String(k.getUTCMonth()+1).padStart(2,'0')}.${String(k.getUTCDate()).padStart(2,'0')} ${String(k.getUTCHours()).padStart(2,'0')}:${String(k.getUTCMinutes()).padStart(2,'0')} KST`;
}

// 데이터 조회 시점 뱃지 (카드/섹션 하단용)
function asOfLine(label, dateOrTs, extra) {
  const k = _kst(dateOrTs);
  const when = k ? `${todayKST(dateOrTs)} ${nowKST(dateOrTs)}` : "정적 샘플";
  return `<div class="as-of"><strong>${label}</strong> ${when}${extra ? ` · ${extra}` : ""}</div>`;
}
// 여러 timestamp(초 또는 ms) 중 가장 최신 시각
function maxTimestamp(values) {
  let max = 0;
  for (const v of values) {
    if (!v) continue;
    const n = typeof v === "number" ? (v < 1e12 ? v * 1000 : v) : new Date(v).getTime();
    if (!isNaN(n) && n > max) max = n;
  }
  return max || null;
}

function metaStrip(...parts) {
  // 페이지 메타 — 오늘 일자만(시각 X). 데이터 조회시점은 각 카드 하단에 별도 표기.
  return `<div class="meta-strip"><span>${todayKST()}</span>${parts.length ? `<span class="dot">◆</span>${parts.map(p => `<span>${p}</span>`).join('<span class="dot">◆</span>')}` : ""}</div>`;
}

// ---------- DASHBOARD ----------
// 시안(간결화): 제목 + 갱신 시각 한 줄 → 지표 타일 → 저평가 Top 5 카드 → 뉴스 3건.
async function renderDashboard(root) {
  root.innerHTML = `
    <div class="title-row">
      <h1 class="page-title">오늘의 시장</h1>
      <span id="dashAsOf" class="muted"></span>
    </div>

    <div id="commodGroups" class="loading">불러오는 중…</div>

    <section class="dash-section">
      <div class="section-head"><h2>저평가 Top 5</h2><a href="#/multi?tab=screener">전체 보기 →</a></div>
      <div id="under5" class="loading">불러오는 중…</div>
    </section>

    <section class="dash-section">
      <div class="section-head"><h2>뉴스</h2><a href="#/news">더보기 →</a></div>
      <div id="marketNews" class="loading">불러오는 중…</div>
    </section>
  `;

  api("/api/commodities").then(groups => {
    const all = Object.values(groups).flat();
    const latest = maxTimestamp(all.map(q => q.timestamp));
    if (latest) $("#dashAsOf").textContent = `${nowKST(latest).replace(" KST", "")} 갱신`;
    $("#commodGroups").className = "";
    $("#commodGroups").innerHTML = all.length ? `<div class="quote-grid" id="quoteGrid">${all.map((q, i) => `
      <div class="quote-tile${i >= 6 ? " extra" : ""}">
        <span class="name">${escapeHtml(q.name)}</span>
        <span class="price">${fmt.num(q.price, 2)}</span>
        <span class="${q.change_pct >= 0 ? 'pos' : 'neg'}">${fmt.pct(q.change_pct/100)}</span>
      </div>`).join("")}</div>
      ${all.length > 6 ? `<button class="more-btn" onclick="this.previousElementSibling.classList.toggle('open');this.textContent=this.previousElementSibling.classList.contains('open')?'접기 ↑':'전체 지표 ${all.length}개 ↓'">전체 지표 ${all.length}개 ↓</button>` : ""}`
      : `<div class="card error">시세를 불러오지 못했습니다.</div>`;
  }).catch(e => {
    $("#commodGroups").innerHTML = `<div class="card error">${e.message}</div>`;
  });

  api("/api/undervalued?n=5").then(list => {
    $("#under5").className = "";
    if (!list.length) { $("#under5").innerHTML = `<div class="muted">조건을 만족하는 종목 없음</div>`; return; }
    $("#under5").innerHTML = `<div class="rank-list">${list.map((r, i) => {
      const v = r.valuation;
      return `<a class="rank-row" href="#/search?q=${encodeURIComponent(v.ticker)}">
        <span class="rank">${i + 1}</span>
        <span class="who"><span class="name">${escapeHtml(v.name)}</span>
          <span class="muted">${fmt.krw(v.current_price)} → ${fmt.krw(v.fair_price)}</span></span>
        <span class="up ${v.upside >= 0 ? 'pos' : 'neg'}">${fmt.pct(v.upside)}</span>
      </a>`;
    }).join("")}</div>`;
  }).catch(e => $("#under5").innerHTML = `<div class="error">${e.message}</div>`);

  // 시장 뉴스: 토픽별 목록을 합쳐 최신 3건만 보여준다 (전체는 뉴스 탭).
  api("/api/news/market?n=4").then(data => {
    const items = Object.values(data).flat()
      .sort((a, b) => (new Date(b.published).getTime() || 0) - (new Date(a.published).getTime() || 0))
      .slice(0, 3);
    $("#marketNews").className = "";
    $("#marketNews").innerHTML = items.length ? `<div class="card">${renderNewsList(items)}</div>`
      : `<div class="card muted">뉴스 없음</div>`;
  }).catch(e => $("#marketNews").innerHTML = `<div class="card error">${e.message}</div>`);
}

function renderQuoteTable(list) {
  if (!list.length) return `<div class="muted">데이터 없음</div>`;
  return `<table>
    <thead><tr><th>종목</th><th>가격</th><th>등락</th></tr></thead>
    <tbody>${list.map(q => `
      <tr class="no-hover">
        <td>${escapeHtml(q.name)}</td>
        <td>${fmt.num(q.price, 2)} ${escapeHtml(q.currency || "")}</td>
        <td class="${q.change_pct >= 0 ? 'pos' : 'neg'}">${fmt.pct(q.change_pct/100)}</td>
      </tr>`).join("")}
    </tbody></table>`;
}

function renderNewsList(items) {
  if (!items || !items.length) return `<div class="muted">뉴스 없음 (네트워크 차단 가능성)</div>`;
  return `<ul class="news-list">${items.map(n => `
    <li>
      <div class="title"><a href="${n.link}" target="_blank" rel="noopener">${escapeHtml(n.title)}</a></div>
      <div class="meta">${escapeHtml(n.source || '')} · ${escapeHtml(fmtDateKST(n.published))}</div>
    </li>`).join("")}</ul>`;
}

// ---------- UNDERVALUED ----------
async function renderUndervalued(root) {
  root.innerHTML = `
    <h1 class="page-title">저평가 Top 10</h1>
    <div class="card">
      <div style="display:flex;gap:12px;align-items:center;margin-bottom:12px">
        <button onclick="reloadUnder()" style="margin-left:auto;padding:6px 12px;background:var(--bg-elev-2);color:var(--text);border:1px solid var(--line);border-radius:6px;cursor:pointer">새로고침</button>
      </div>
      <div id="undertable" class="loading">불러오는 중…</div>
    </div>
    <details class="card fold">
      <summary>스크리닝 기준</summary>
      <ul class="thesis">
        <li>적정주가 대비 상승여력 (Upside) > 0</li>
        <li>ROE ≥ 5% (자본효율성 확보)</li>
        <li>당기순이익 흑자</li>
        <li>순부채/EBITDA ≤ 4 (재무 건전성)</li>
        <li>정렬 = 상승여력(Upside) 높은 순 (점수 컬럼은 참고용)</li>
      </ul>
    </details>
  `;
  loadUnder();
}

window.reloadUnder = () => loadUnder();

async function loadUnder() {
  $("#undertable").innerHTML = `<div class="loading">불러오는 중…</div>`;
  try {
    const list = await api("/api/undervalued?n=10");
    if (!list.length) { $("#undertable").innerHTML = `<div class="muted">조건을 만족하는 종목 없음</div>`; return; }
    const priceTs = maxTimestamp(list.map(r => r.price_as_of));
    $("#undertable").innerHTML = renderScreenTable(list) + asOfLine("현재가", priceTs, "재무 DART 2025-12 결산 · 9모델 가중평균");
    bindRowClicks($("#undertable"));
  } catch (e) {
    $("#undertable").innerHTML = `<div class="error">${e.message}</div>`;
  }
}

function renderScreenTable(list) {
  return `<table>
    <thead><tr>
      <th>종목</th><th>섹터</th><th>현재가</th><th>적정가</th><th>상승여력</th>
      <th>ROE</th><th>PER</th><th>PBR</th><th>등급</th><th>점수</th>
    </tr></thead>
    <tbody>${list.map(r => {
      const v = r.valuation;
      const ratingCls = v.rating === "STRONG_BUY" ? "strong-buy" : v.rating === "BUY" ? "buy" : v.rating === "HOLD" ? "hold" : "sell";
      return `<tr data-q="${v.ticker}">
        <td><strong>${escapeHtml(v.name)}</strong> <span class="muted">${v.ticker}</span></td>
        <td class="muted">${escapeHtml(v.sector)}</td>
        <td>${fmt.krw(v.current_price)}</td>
        <td>${fmt.krw(v.fair_price)}</td>
        <td class="${v.upside >= 0 ? 'pos' : 'neg'}">${fmt.pct(v.upside)}</td>
        <td>${fmt.pct(r.roe || 0, 1)}</td>
        <td>${fmt.num(r.per_now, 1)}</td>
        <td>${fmt.num(r.pbr_now, 2)}</td>
        <td><span class="tag ${ratingCls}">${v.rating}</span></td>
        <td>${(r.score * 100).toFixed(1)}</td>
      </tr>`;
    }).join("")}</tbody></table>`;
}

function bindRowClicks(container) {
  container.querySelectorAll("tr[data-q]").forEach(tr => {
    tr.addEventListener("click", () => navigate("/search", { q: tr.dataset.q }));
  });
}

// ---------- SEARCH ----------
async function renderSearch(root, params) {
  const q = params.q || "";
  root.innerHTML = `
    <h1 class="page-title">다중모델 평가</h1>
    <form id="searchForm" class="page-search">
      <input id="qInp" type="text" value="${escapeHtml(q)}" placeholder="기업명 또는 종목코드" autocomplete="off">
      <button type="submit">평가</button>
    </form>
    <div id="searchResult"></div>
  `;
  const inp = $("#qInp");
  attachAutocomplete(inp, (item) => navigate("/search", { q: item.ticker }));
  $("#searchForm").addEventListener("submit", e => {
    e.preventDefault();
    const v = inp.value.trim();
    if (v) navigate("/search", { q: v });
  });
  if (q) loadSearch(q);
}

async function loadSearch(q) {
  const out = $("#searchResult");
  out.innerHTML = `<div class="loading">평가 중…</div>`;
  try {
    const data = await api(`/api/valuation?q=${encodeURIComponent(q)}`, { timeout: 15000 });
    if (data.error) {
      const sug = (data.suggestions || []).map(s => `
        <a href="#/search?q=${encodeURIComponent(s.ticker)}" class="suggest-pill">
          ${escapeHtml(s.name)} <span class="muted">${s.ticker}</span>
        </a>`).join(" ");
      out.innerHTML = `
        <div class="card error">${escapeHtml(data.error)}</div>
        ${sug ? `<div class="card"><div class="muted" style="margin-bottom:8px">유사 종목 추천:</div>${sug}</div>` : ""}
      `;
      return;
    }
    out.innerHTML = renderValuationDetail(data);
  } catch (e) {
    out.innerHTML = `<div class="error">${e.message}</div>`;
  }
}

function renderValuationDetail(data) {
  // 시안(간결화): 종목 → 현재가·적정가·상승여력 → 모델별 막대 → 핵심 재무 6개(나머지 접기) → 종합 분석.
  const f = data.financials;
  const v = data.valuation;
  const q = data.quote || null;
  const priceFmt = f.exchange && !f.exchange.startsWith("KOS") ? (n) => "$" + fmt.num(n, 2) : fmt.krw;
  const chg = q && q.change_pct != null
    ? `<span class="${q.change_pct >= 0 ? 'pos' : 'neg'}">${q.change_pct >= 0 ? "+" : ""}${(q.change_pct || 0).toFixed(2)}%</span>` : "";

  const modelEntries = Object.entries(v.by_model || {})
    .map(([k, val]) => ({ name: k, value: val, weight: (v.weights && v.weights[k]) || 0 }))
    .filter(m => m.value > 0).sort((a, b) => b.weight - a.weight);
  const maxModelVal = Math.max(...modelEntries.map(m => m.value), 1);
  const pctOr = (x, d = 1) => x ? fmt.pct(x, d) : "-";

  return `
    <div class="stock-head"><h2>${escapeHtml(f.name)}</h2><span class="muted">${escapeHtml(f.ticker)} · ${escapeHtml(f.sector || "")}</span></div>

    <div class="card sum-card">
      <div class="sum-grid">
        <div><span class="muted">현재가</span><span>${priceFmt(f.current_price)}</span>${chg}</div>
        <div><span class="muted">적정가</span><span>${priceFmt(v.fair_price)}</span><span class="muted">9개 모델</span></div>
        <div><span class="muted">상승여력</span><span class="${v.upside >= 0 ? 'pos' : 'neg'}">${fmt.pct(v.upside)}</span><span class="rating-chip">${v.rating}</span></div>
      </div>
    </div>

    <div class="card">
      <div class="section-head"><h3>모델별 적정가</h3><span class="muted" style="font-size:12px">가중치</span></div>
      ${modelEntries.length ? modelEntries.map(m => `
        <div class="model-row">
          <span class="name">${modelLabel(m.name)}</span>
          <div class="bar"><div class="fill" style="width:${(m.value / maxModelVal * 100).toFixed(1)}%"></div></div>
          <span class="val">${priceFmt(m.value)}</span>
          <span class="w muted">${(m.weight * 100).toFixed(0)}%</span>
        </div>`).join("") : `<div class="muted">산출 가능한 모델 없음</div>`}
      ${(v.notes || []).length ? `<div class="muted" style="margin-top:10px;font-size:12px">${v.notes.map(escapeHtml).join(" / ")}</div>` : ""}
    </div>

    <div class="card">
      <h3>핵심 재무</h3>
      <div class="fin-grid">
        <div><span class="muted">PER</span><span>${fmt.num(f.per_now)}</span></div>
        <div><span class="muted">PBR</span><span>${fmt.num(f.pbr_now)}</span></div>
        <div><span class="muted">ROE</span><span>${pctOr(f.roe)}</span></div>
        <div><span class="muted">EPS</span><span>${priceFmt(f.eps)}</span></div>
        <div><span class="muted">BPS</span><span>${priceFmt(f.bps)}</span></div>
        <div><span class="muted">FCF</span><span>${fmt.bigKrw(f.fcf)}</span></div>
      </div>
      <details class="fold" style="margin-top:12px">
        <summary>재무 전체</summary>
        <div class="kv-row"><span>섹터 PER / PBR</span><span>${f.sector_per || '-'} / ${f.sector_pbr || '-'}</span></div>
        <div class="kv-row"><span>EPS 성장률 추정</span><span>${pctOr(f.growth_rate)}</span></div>
        <div class="kv-row"><span>EBITDA</span><span>${fmt.bigKrw(f.ebitda)}</span></div>
        <div class="kv-row"><span>순부채</span><span>${f.net_debt ? fmt.bigKrw(f.net_debt) : '-'}</span></div>
        <div class="kv-row"><span>발행주식수</span><span>${f.shares_outstanding ? fmt.num(f.shares_outstanding, 0) + '주' : '-'}</span></div>
        ${f.basis ? `<div class="kv-row"><span>재무 기준</span><span>${escapeHtml(f.basis)}</span></div>` : ""}
      </details>
    </div>

    <a class="cta" href="#/analysis?q=${encodeURIComponent(f.ticker)}">종합 분석 보기 →</a>
  `;
}

function modelLabel(k) {
  const map = {
    dcf: "DCF", rim: "RIM", per: "PER 멀티플", pbr: "PBR 멀티플",
    psr: "PSR 멀티플", ev_ebitda: "EV/EBITDA", graham_number: "Graham#",
    graham_intrinsic: "Graham 본질가치", lynch: "Lynch (PEG=1)",
  };
  return map[k] || k;
}

// ---------- RECOMMEND ----------
async function renderRecommend(root, params) {
  const q = params.q || "";
  root.innerHTML = `
    <h1 class="page-title">투자 분석</h1>
    <div class="card">
      <form id="recForm" style="display:flex;gap:8px;position:relative">
        <input id="rqInp" type="text" value="${escapeHtml(q)}" placeholder="기업명 또는 종목코드" autocomplete="off"
          style="flex:1;padding:10px 12px;background:var(--bg-elev-2);border:1px solid var(--line);color:var(--text);border-radius:6px">
        <button type="submit" style="padding:10px 20px;background:var(--accent);color:#00322e;border:none;border-radius:6px;cursor:pointer;font-weight:600">분석</button>
      </form>
    </div>
    <div id="recResult"></div>
  `;
  const inp = $("#rqInp");
  attachAutocomplete(inp, (item) => navigate("/recommend", { q: item.ticker }));
  $("#recForm").addEventListener("submit", e => {
    e.preventDefault();
    const v = inp.value.trim();
    if (v) navigate("/recommend", { q: v });
  });
  if (q) loadRecommend(q);
}

async function loadRecommend(q) {
  const out = $("#recResult");
  out.innerHTML = `<div class="loading">분석 중… (가치평가 + 뉴스 감성 + 변동성)</div>`;
  try {
    const d = await api(`/api/recommend?q=${encodeURIComponent(q)}`, { timeout: 15000 });
    if (d.error) {
      const sug = (d.suggestions || []).map(s => `<a href="#/recommend?q=${encodeURIComponent(s.ticker)}" class="suggest-pill">${escapeHtml(s.name)} <span class="muted">${s.ticker}</span></a>`).join(" ");
      out.innerHTML = `<div class="card error">${escapeHtml(d.error)}</div>${sug?`<div class="card">${sug}</div>`:""}`;
      return;
    }
    out.innerHTML = renderRecommendation(d);
  } catch (e) {
    out.innerHTML = `<div class="error">${e.message}</div>`;
  }
}

function renderRecommendation(d) {
  const f = d.financials, v = d.valuation, r = d.recommendation;
  const ratingCls = r.action === "BUY" ? "buy" : r.action === "SELL" ? "sell" : "hold";
  const horizonColor = r.horizon.includes("장기") ? "var(--accent)" : r.horizon.includes("단기") ? "var(--accent-2)" : "var(--warn)";
  const news = (d.news || []).slice(0, 5);
  const priceFmt = f.exchange && !f.exchange.startsWith("KOS") ? (n) => "$" + fmt.num(n, 2) : fmt.krw;

  return `
    <div class="grid-4">
      <div class="kpi"><div class="label">종목</div><div class="value">${escapeHtml(f.name)}</div><div class="sub">${f.ticker} · ${escapeHtml(f.exchange||"")}</div></div>
      <div class="kpi"><div class="label">투자 호라이즌</div><div class="value" style="color:${horizonColor}">${escapeHtml(r.horizon)}</div><div class="sub">신뢰도 ${(r.confidence*100).toFixed(0)}%</div></div>
      <div class="kpi"><div class="label">행동</div><div class="value"><span class="tag ${ratingCls}">${r.action}</span></div></div>
      <div class="kpi"><div class="label">변동성 (연환산)</div><div class="value">${r.volatility_pct ? r.volatility_pct.toFixed(1) + '%' : '-'}</div><div class="sub">뉴스 감성 ${(r.news_sentiment*100).toFixed(0)}</div></div>
    </div>

    <div class="grid-2">
      <div class="card">
        <h3>단기 매매 가격대</h3>
        <table>
          <tr class="no-hover"><td>현재가</td><td><strong>${priceFmt(f.current_price)}</strong></td></tr>
          <tr class="no-hover"><td>적정 매수 (Buy Zone)</td><td class="pos"><strong>≤ ${priceFmt(r.short_term_buy_zone)}</strong></td></tr>
          <tr class="no-hover"><td>적정 매도 (Sell Zone)</td><td class="warn"><strong>≥ ${priceFmt(r.short_term_sell_zone)}</strong></td></tr>
          <tr class="no-hover"><td>손절가 (Stop Loss)</td><td class="neg"><strong>${priceFmt(r.stop_loss)}</strong></td></tr>
        </table>
        <div class="muted" style="margin-top:8px">
          매수 = min(현재가, 적정가) × 0.95 / 매도 = 적정가 × 1.02 / 손절 = 매수 × 0.92
        </div>
      </div>

      <div class="card">
        <h3>장기 투자 사유</h3>
        <ul class="thesis">${r.long_term_thesis.map(t => `<li>${escapeHtml(t)}</li>`).join("")}</ul>
        ${r.risks.length ? `<h3 style="margin-top:14px">리스크</h3><ul class="risk-list">${r.risks.map(rk => `<li>${escapeHtml(rk)}</li>`).join("")}</ul>` : ""}
      </div>
    </div>

    <div class="card">
      <h3>최근 뉴스 (감성분석 기반 입력)</h3>
      ${news.length ? renderNewsList(news) : `<div class="muted">뉴스 조회 실패 또는 결과 없음</div>`}
    </div>
  `;
}

// ---------- SY ANALYSIS (00 · 기업가치분석) ----------
// 단일 기업 — 검색 → 자동 데이터 수집(OpenDart + 네이버 + Yahoo) → CAPM/WACC/DCF/자산/상대 → 투자 등급.

const SY_RATING_TIERS = [
  { min:  0.30, code: "STRONG_BUY",  emoji: "🚀", label: "강력 매수" },
  { min:  0.15, code: "BUY",         emoji: "📈", label: "매수" },
  { min:  0.05, code: "ACCUMULATE",  emoji: "⬆️", label: "분할 매수" },
  { min: -0.05, code: "HOLD",        emoji: "➡️", label: "보유" },
  { min: -0.15, code: "REDUCE",      emoji: "⬇️", label: "비중 축소" },
  { min: -0.30, code: "SELL",        emoji: "📉", label: "매도" },
  { min: -Infinity, code: "STRONG_SELL", emoji: "💥", label: "강력 매도" },
];

function syRating(upside) {
  for (const t of SY_RATING_TIERS) {
    if (upside >= t.min) return t;
  }
  return SY_RATING_TIERS[SY_RATING_TIERS.length - 1];
}

async function renderSyAnalysis(root, params) {
  const q = params.q || "";
  root.innerHTML = `
    <h1 class="page-title">기업가치 평가</h1>

    <form id="syaForm" class="page-search">
      <input id="syaInp" type="text" value="${escapeHtml(q)}" placeholder="기업명 또는 종목코드" autocomplete="off">
      <button type="submit">평가</button>
    </form>

    <div id="syaResult"></div>
  `;
  const inp = $("#syaInp");
  attachAutocomplete(inp, (item) => navigate("/sy-analysis", { q: item.ticker }));
  $("#syaForm").addEventListener("submit", e => {
    e.preventDefault();
    const v = inp.value.trim();
    if (v) navigate("/sy-analysis", { q: v });
  });
  if (q) loadSyAnalysis(q);
}

async function loadSyAnalysis(q) {
  const out = $("#syaResult");
  out.innerHTML = `
    <div class="card loading">불러오는 중…</div>`;
  try {
    const d = await api(`/api/sy/evaluate?q=${encodeURIComponent(q)}`, { timeout: 15000 });
    if (d.error) {
      const sug = (d.suggestions || []).map(s =>
        `<a href="#/sy-analysis?q=${encodeURIComponent(s.ticker)}" class="suggest-pill">${escapeHtml(s.name)} <span class="muted">${s.ticker}</span></a>`
      ).join(" ");
      out.innerHTML = `
        <div class="card error">${escapeHtml(d.error)}</div>
        ${d.hint ? `<div class="card muted">${escapeHtml(d.hint)}</div>` : ""}
        ${sug ? `<div class="card">${sug}</div>` : ""}
      `;
      return;
    }
    out.innerHTML = renderSyAnalysisContent(d) +
      asOfLine("평가 기준일", d.price_as_of || Date.now(), `재무 ${d.financials_basis || "-"} · 자동 피어 멀티플`);
    attachAccordionToggles(out);
  } catch (e) {
    out.innerHTML = `<div class="card error">${e.message}</div>`;
  }
}

function renderSyAnalysisContent(d) {
  // 시안(간결화): 요약 카드만 먼저, 산출 근거는 펼침.
  const upside = d.upside_per_share || 0;
  const tier = syRating(upside);
  return `
    ${renderSySummary(d, tier, upside)}
    <div id="syDetailExpand" class="accordion-body" style="display:none">
      ${renderSyDetailSections(d)}
    </div>
  `;
}

function renderSySummary(d, tier, upside, withToggle = true) {
  return `
    <div class="card sum-card">
      <div class="sum-head">
        <span class="sum-name">${escapeHtml(d.name)} <span class="muted">${escapeHtml(d.ticker || "")}</span></span>
        <span class="rating-chip">${tier.code}</span>
      </div>
      <div class="sum-grid">
        <div><span class="muted">현재가</span><span>${fmt.krw(d.current_price)}</span></div>
        <div><span class="muted">적정가</span><span>${fmt.krw(d.fair_price_mid)}</span></div>
        <div><span class="muted">상승여력</span><span class="${upside >= 0 ? 'pos' : 'neg'}">${fmt.pct(upside)}</span></div>
      </div>
      ${withToggle ? `<button class="accordion-toggle link-toggle" data-target="#syDetailExpand">▼ 산출 근거</button>` : ""}
    </div>`;
}

// ---------- SY 산출 근거 (02 단일 탭 펼침 · SY 상세 페이지 공용) ----------
function renderSyDetailSections(d) {
  const inp = d.inputs || {};
  const peers = inp.peers || [];
  const mcap = d.market_cap || 0;
  const rows = [
    ["수익가치", d.income_min, d.income_mid, d.income_max],
    ["자산가치", d.asset_liquidation, d.asset_book, d.asset_book],
    ["상대가치", d.market_min, d.market_mid, d.market_max],
  ];
  const top = Math.max(mcap, ...rows.map(r => r[3] || 0)) * 1.05 || 1;
  const pos = v => Math.max(0, Math.min(100, ((v || 0) / top) * 100));
  const vs = v => mcap && v ? fmt.pct((v - mcap) / mcap) : "-";
  const pct = v => v == null ? "-" : (v * 100).toFixed(1) + "%";

  return `
    <div class="card">
      <div class="calc-row"><span class="muted">종합 기업가치</span><span>${bigKrwAuto(d.enterprise_mid)}</span></div>
      <div class="calc-row"><span class="muted">÷ 발행주식수</span><span>${fmt.num(d.shares_outstanding, 0)}주</span></div>
      <div class="calc-row calc-total"><span>주당 적정가</span><span>${fmt.krw(d.fair_price_mid)}</span></div>
    </div>

    <div class="card">
      <h3>3가지 접근법</h3>
      ${rows.map(([label, lo, mid, hi]) => `
        <div class="range-row">
          <div class="range-head"><span>${label}</span>
            <span>${bigKrwAuto(mid)} <span class="${mid > mcap ? 'pos' : 'neg'}">${vs(mid)}</span></span></div>
          ${hi > 0 ? `<div class="range-track"><div class="range-bar" style="left:${pos(lo)}%;width:${Math.max(pos(hi) - pos(lo), 0.6)}%"></div><div class="range-mid" style="left:${pos(mid)}%"></div></div>
          <div class="range-ends muted"><span>min ${bigKrwAuto(lo)}</span><span>max ${bigKrwAuto(hi)}</span></div>` : `<div class="muted">산출 불가</div>`}
        </div>`).join("")}
      <div class="muted" style="font-size:12px">오른쪽 % = 시가총액 대비</div>
    </div>

    <div class="card">
      <h3>방법별 산출</h3>
      ${(d.detail_rows || []).map(r => `
        <div class="kv-row"><span><span class="muted kv-group">${escapeHtml(r.approach)}</span>${escapeHtml(r.method)}</span><span>${bigKrwAuto(r.value)}</span></div>`).join("") || `<div class="muted">없음</div>`}
    </div>

    <div class="card">
      <div class="peer-row peer-head"><h3>피어 비교</h3><span>PER</span><span>PBR</span></div>
      ${peers.map(p => `<div class="peer-row"><span>${escapeHtml(p.name || '')}</span><span>${p.per ?? '-'}</span><span>${p.pbr ?? '-'}</span></div>`).join("")
        || `<div class="muted">개별 피어 없음 — 섹터 평균 사용</div>`}
      <div class="peer-row peer-avg"><span>피어 평균 (사용값)</span><span>${inp.peer_per_avg?.toFixed(2) || '-'}</span><span>${inp.peer_pbr_avg?.toFixed(2) || '-'}</span></div>
    </div>

    <details class="card fold">
      <summary>할인율 · 성장률 가정</summary>
      <div class="kv-row"><span>WACC</span><span>${pct(inp.wacc)}</span></div>
      <div class="kv-row"><span>베타</span><span>${inp.beta != null ? inp.beta.toFixed(2) : '-'}</span></div>
      <div class="kv-row"><span>단기 / 장기 / 영구 성장률</span><span>${pct(inp.growth_rate_short)} / ${pct(inp.growth_rate_long)} / ${pct(inp.terminal_growth)}</span></div>
      <div class="kv-row"><span>예측기간</span><span>${inp.forecast_years || '-'}년</span></div>
    </details>

    <details class="card fold">
      <summary>재무 입력값</summary>
      <div class="kv-row"><span>매출액</span><span>${bigKrwAuto(inp.revenue)}</span></div>
      <div class="kv-row"><span>영업이익</span><span>${bigKrwAuto(inp.operating_income)}</span></div>
      <div class="kv-row"><span>당기순이익</span><span>${bigKrwAuto(inp.net_income)}</span></div>
      <div class="kv-row"><span>EBITDA</span><span>${bigKrwAuto(inp.ebitda)}</span></div>
      <div class="kv-row"><span>FCFF</span><span>${bigKrwAuto(inp.fcf)}</span></div>
      <div class="kv-row"><span>자산총계</span><span>${bigKrwAuto(inp.total_assets)}</span></div>
      <div class="kv-row"><span>부채총계</span><span>${bigKrwAuto(inp.total_liabilities)}</span></div>
      <div class="kv-row"><span>순자산</span><span>${bigKrwAuto(inp.total_equity)}</span></div>
      <div class="kv-row"><span>순부채</span><span>${bigKrwAuto(inp.net_debt)}</span></div>
    </details>

    <div class="grade-legend muted">
      <span>등급 기준(상승여력)</span><span>STRONG BUY ≥30%</span><span>BUY 15~30%</span><span>ACCUMULATE 5~15%</span>
      <span>HOLD ±5%</span><span>REDUCE −5~−15%</span><span>SELL −15~−30%</span><span>STRONG SELL &lt;−30%</span>
    </div>
  `;
}

// 페이지 어디서든 .accordion-toggle 클릭 시 data-target 요소 펼침/접힘.
function attachAccordionToggles(scope) {
  (scope || document).querySelectorAll(".accordion-toggle").forEach(btn => {
    if (btn.dataset.bound === "1") return;
    btn.dataset.bound = "1";
    btn.addEventListener("click", () => {
      const sel = btn.dataset.target;
      const tgt = sel && document.querySelector(sel);
      if (!tgt) return;
      const open = tgt.style.display !== "none";
      tgt.style.display = open ? "none" : "block";
      btn.textContent = (open ? "▼ " : "▲ ") + btn.textContent.replace(/^[▼▲]\s*/, "");
    });
  });
}

// ---------- SY SCREENER ----------
function bigKrwAuto(n) {
  if (n === null || n === undefined) return "-";
  const abs = Math.abs(n);
  if (abs >= 1e12) return (n / 1e12).toFixed(2) + "조";
  if (abs >= 1e8)  return (n / 1e8).toFixed(0) + "억";
  return new Intl.NumberFormat("ko-KR").format(Math.round(n)) + "원";
}

// 기업가치(원) ÷ 발행주식수 = 주당 적정가. 값/주식수 없으면 '-'.
function perShareKrw(value, shares) {
  if (!value || !shares || shares <= 0) return "-";
  return fmt.krw(value / shares);
}

async function renderSyScreener(root) {
  root.innerHTML = `
    <h1 class="page-title">SY 저평가 Top 10</h1>
    <div class="card">
      <div id="sytable" class="loading">불러오는 중…</div>
    </div>
    <details class="card fold">
      <summary>산출 기준</summary>
      <ul class="thesis">
        <li><strong>수익가치</strong>: ① DCF (FCFF 10년 + 영구가치) ② EBITDA × 동종 EV/EBITDA ③ 영업이익 × 10배</li>
        <li><strong>자산가치</strong>: 자산총계 − 부채총계 (= 순자산), 청산가치 = 순자산 × 0.7</li>
        <li><strong>상대가치</strong>: ① PER × 순이익 ② PBR × 순자산 ③ PSR × 매출 ④ EV/EBITDA × EBITDA − 순부채</li>
        <li><strong>종합</strong>: 계산된 접근법만 평균(2개면 ÷2) → mid, 범위는 min / max → 시총 비교</li>
      </ul>
    </details>
  `;
  try {
    const list = await api("/api/sy/undervalued?n=20");
    if (!list.length) { $("#sytable").innerHTML = `<div class="muted">조건을 만족하는 종목 없음</div>`; return; }
    const priceTs = maxTimestamp(list.map(r => r.price_as_of));
    $("#sytable").innerHTML = renderSyScreenTable(list) + asOfLine("현재가", priceTs, "재무 DART 2025-12 결산 · 자동 피어그룹 멀티플");
    bindSyRowClicks($("#sytable"));
  } catch (e) {
    $("#sytable").innerHTML = `<div class="error">${e.message}</div>`;
  }
}

function renderSyScreenTable(list) {
  return `<table>
    <thead><tr>
      <th>종목</th><th>섹터</th><th>현재가</th>
      <th>SY 주당적정가</th><th>주당 상승여력</th>
      <th>시총</th><th>종합 기업가치</th>
      <th>등급</th>
    </tr></thead>
    <tbody>${list.map(r => {
      const ratingCls = r.rating === "STRONG_BUY" ? "strong-buy" : r.rating === "BUY" || r.rating === "ACCUMULATE" ? "buy" : r.rating === "HOLD" ? "hold" : "sell";
      return `<tr data-q="${r.ticker}">
        <td><strong>${escapeHtml(r.name)}</strong> <span class="muted">${r.ticker}</span></td>
        <td class="muted">${escapeHtml(r.sector)}</td>
        <td>${fmt.krw(r.current_price)}</td>
        <td><strong style="color:var(--accent)">${fmt.krw(r.fair_price_mid)}</strong></td>
        <td class="${r.upside_per_share >= 0 ? 'pos' : 'neg'}"><strong>${fmt.pct(r.upside_per_share)}</strong></td>
        <td>${bigKrwAuto(r.market_cap)}</td>
        <td>${bigKrwAuto(r.enterprise_mid)}</td>
        <td><span class="tag ${ratingCls}">${r.rating}</span></td>
      </tr>`;
    }).join("")}</tbody></table>`;
}

function bindSyRowClicks(container) {
  container.querySelectorAll("tr[data-q]").forEach(tr => {
    tr.addEventListener("click", () => navigate("/sy-detail", { q: tr.dataset.q }));
  });
}

// ---------- SY DETAIL ----------
async function renderSyDetail(root, params) {
  const q = params.q || "";
  root.innerHTML = `
    <h1 class="page-title">SY 적정가</h1>
    <div class="card">
      <form id="syForm" style="display:flex;gap:8px;position:relative">
        <input id="syInp" type="text" value="${escapeHtml(q)}" placeholder="기업명 또는 종목코드" autocomplete="off"
          style="flex:1;padding:10px 12px;background:var(--bg-elev-2);border:1px solid var(--line);color:var(--text);border-radius:6px;font-size:14px">
        <button type="submit" style="padding:10px 20px;background:var(--accent);color:#00322e;border:none;border-radius:6px;cursor:pointer;font-weight:600">분석</button>
      </form>
    </div>
    <div id="syResult"></div>
  `;
  const inp = $("#syInp");
  attachAutocomplete(inp, (item) => navigate("/sy-detail", { q: item.ticker }));
  $("#syForm").addEventListener("submit", e => {
    e.preventDefault();
    const v = inp.value.trim();
    if (v) navigate("/sy-detail", { q: v });
  });
  if (q) loadSyDetail(q);
}

async function loadSyDetail(q) {
  const out = $("#syResult");
  out.innerHTML = `<div class="loading">불러오는 중…</div>`;
  try {
    const d = await api(`/api/sy/evaluate?q=${encodeURIComponent(q)}`, { timeout: 15000 });
    if (d.error) {
      const sug = (d.suggestions || []).map(s => `<a href="#/sy-detail?q=${encodeURIComponent(s.ticker)}" class="suggest-pill">${escapeHtml(s.name)} <span class="muted">${s.ticker}</span></a>`).join(" ");
      out.innerHTML = `
        <div class="card error">${escapeHtml(d.error)}</div>
        ${d.hint ? `<div class="card muted">${escapeHtml(d.hint)}</div>` : ""}
        ${sug ? `<div class="card">${sug}</div>` : ""}
      `;
      return;
    }
    out.innerHTML = renderSyDetailContent(d) + asOfLine("현재가", d.price_as_of, `재무 ${d.financials_basis || "-"} · 피어 멀티플 sample 고정`);
  } catch (e) {
    out.innerHTML = `<div class="error">${e.message}</div>`;
  }
}

function renderSyDetailContent(d) {
  const upside = d.upside_per_share || 0;
  return renderSySummary(d, syRating(upside), upside, false) + renderSyDetailSections(d);
}

// ---------- NEWS (topical) ----------
async function renderNews(root) {
  root.innerHTML = `
    <h1 class="page-title">뉴스</h1>
    <div id="topics" class="loading">불러오는 중…</div>
  `;
  try {
    const data = await api("/api/news/topics?n=5");
    const html = Object.entries(data).map(([topic, items]) => `
      <div class="card">
        <h3>${escapeHtml(topic)} <span class="muted" style="font-weight:400">(${items.length})</span></h3>
        ${renderNewsList(items)}
      </div>
    `).join("");
    $("#topics").innerHTML = html || `<div class="card error">뉴스를 불러오지 못했습니다 (네트워크 차단 가능).</div>`;
  } catch (e) {
    $("#topics").innerHTML = `<div class="card error">${e.message}</div>`;
  }
}

// ---------- ANALYTICS ----------
async function renderAnalytics(root) {
  root.innerHTML = `
    <h1 class="page-title">Admin Console</h1>

    <div class="card" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
      <span class="muted" style="font-family:var(--mono);font-size:11px;letter-spacing:0.05em">PERIOD:</span>
      <button data-hr="1"   onclick="loadAnalytics(1)"   class="aprd-btn">1H</button>
      <button data-hr="24"  onclick="loadAnalytics(24)"  class="aprd-btn active">24H</button>
      <button data-hr="168" onclick="loadAnalytics(168)" class="aprd-btn">7D</button>
      <button data-hr="720" onclick="loadAnalytics(720)" class="aprd-btn">30D</button>
      <button data-hr="8760" onclick="loadAnalytics(8760)" class="aprd-btn">ALL</button>
      <a href="#/analytics" onclick="loadAnalytics(24);return false" style="margin-left:auto;font-family:var(--mono);font-size:11px;letter-spacing:0.05em;text-transform:uppercase">↻ Refresh</a>
    </div>

    <div id="anaKpis"></div>
    <div id="anaCharts"></div>
    <div id="anaRecent"></div>
  `;
  // 버튼 스타일 동적 추가
  if (!document.getElementById('aprd-style')) {
    const s = document.createElement('style');
    s.id = 'aprd-style';
    s.textContent = `
      .aprd-btn { padding:6px 14px; background:var(--bg); color:var(--text); border:1px solid var(--line); font-family:var(--mono); font-size:11px; letter-spacing:0.05em; cursor:pointer; }
      .aprd-btn.active { background:var(--text); color:var(--bg); border-color:var(--text); }
      .aprd-btn:hover { background:var(--bg-elev-2); }
    `;
    document.head.appendChild(s);
  }
  loadAnalytics(24);
}
window.loadAnalytics = loadAnalytics;

async function loadAnalytics(hours) {
  document.querySelectorAll('.aprd-btn').forEach(b => b.classList.toggle('active', String(b.dataset.hr) === String(hours)));
  const kpiBox = $("#anaKpis");
  const chartBox = $("#anaCharts");
  const recentBox = $("#anaRecent");
  if (kpiBox) kpiBox.innerHTML = `<div class="loading">불러오는 중…</div>`;
  if (chartBox) chartBox.innerHTML = "";
  if (recentBox) recentBox.innerHTML = "";

  try {
    const [s, recent] = await Promise.all([
      api(`/api/admin/analytics/summary?hours=${hours}`),
      api(`/api/admin/analytics/recent?n=100`),
    ]);

    // KPIs
    kpiBox.innerHTML = `
      <div class="grid-4">
        <div class="kpi"><div class="label">Total requests (${hours}h)</div><div class="value">${fmt.num(s.total, 0)}</div></div>
        <div class="kpi"><div class="label">Unique IPs</div><div class="value">${fmt.num(s.unique_ips, 0)}</div></div>
        <div class="kpi"><div class="label">Unique paths</div><div class="value">${fmt.num(s.unique_paths, 0)}</div></div>
        <div class="kpi"><div class="label">Req per IP</div><div class="value">${s.unique_ips ? (s.total/s.unique_ips).toFixed(1) : '-'}</div></div>
      </div>
    `;

    // Charts
    chartBox.innerHTML = `
      <div class="grid-2">
        <div class="card">
          <h3>Hourly traffic (KST)</h3>
          ${renderHourlyChart(s.hourly_kst || [])}
        </div>
        <div class="card">
          <h3>Daily traffic (last 7d)</h3>
          ${renderDailyChart(s.daily || [])}
        </div>
      </div>
      <div class="grid-2">
        <div class="card">
          <h3>Top paths</h3>
          ${renderRankBars(s.top_paths || [], 'path')}
        </div>
        <div class="card">
          <h3>Top IPs</h3>
          ${renderRankBars(s.top_ips || [], 'ip')}
        </div>
      </div>
      <div class="grid-3">
        <div class="card">
          <h3>디바이스</h3>
          ${renderPieList(s.devices || {})}
        </div>
        <div class="card">
          <h3>운영체제</h3>
          ${renderPieList(s.os || {})}
        </div>
        <div class="card">
          <h3>브라우저</h3>
          ${renderPieList(s.browsers || {})}
        </div>
      </div>
    `;

    // Recent log
    recentBox.innerHTML = `
      <div class="card">
        <h3>Recent requests (${recent.length})</h3>
        <div style="max-height:500px;overflow-y:auto">
          <table>
            <thead><tr><th>시각</th><th>페이지</th><th>IP</th><th>디바이스</th><th>OS</th><th>브라우저</th><th>상태</th></tr></thead>
            <tbody>${recent.map(r => `
              <tr class="no-hover">
                <td><code style="font-size:11px">${escapeHtml(r.ts)}</code></td>
                <td><code style="font-size:11px">${escapeHtml(r.path)}</code></td>
                <td><code style="font-size:11px">${escapeHtml(r.ip || '-')}</code></td>
                <td>${escapeHtml(r.device || '-')}</td>
                <td>${escapeHtml(r.os || '-')}</td>
                <td>${escapeHtml(r.browser || '-')}</td>
                <td class="${r.status >= 400 ? 'neg' : ''}">${r.status}</td>
              </tr>`).join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;
  } catch (e) {
    kpiBox.innerHTML = `<div class="card error">${e.message}</div>`;
  }
}

function renderHourlyChart(rows) {
  if (!rows.length) return `<div class="muted">데이터 없음</div>`;
  const map = new Map(rows.map(r => [r.hour, r.count]));
  const max = Math.max(...rows.map(r => r.count), 1);
  // 0~23시 전체 표시
  let html = `<div style="display:flex;align-items:flex-end;gap:2px;height:140px;padding:8px 0;border-bottom:1px solid var(--line)">`;
  for (let h = 0; h < 24; h++) {
    const c = map.get(h) || 0;
    const pct = (c / max * 100).toFixed(1);
    html += `<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:2px" title="${h}시: ${c}">
      <div style="width:100%;height:${pct}%;background:var(--text);min-height:${c?'2px':'0'}"></div>
    </div>`;
  }
  html += `</div>`;
  html += `<div style="display:flex;justify-content:space-between;font-family:var(--mono);font-size:10px;color:var(--text-dim);margin-top:4px">
    <span>0시</span><span>6시</span><span>12시</span><span>18시</span><span>23시</span>
  </div>`;
  return html;
}

function renderDailyChart(rows) {
  if (!rows.length) return `<div class="muted">데이터 없음</div>`;
  const max = Math.max(...rows.map(r => r.count), 1);
  return `<table>
    <thead><tr><th>Date</th><th>Req</th><th>Unique</th><th></th></tr></thead>
    <tbody>${rows.map(r => `
      <tr class="no-hover">
        <td><code style="font-size:11px">${escapeHtml(r.date)}</code></td>
        <td>${r.count}</td>
        <td class="muted">${r.unique}</td>
        <td style="width:50%"><div style="height:6px;background:var(--bg-elev-2);position:relative"><div style="height:100%;background:var(--text);width:${(r.count/max*100).toFixed(1)}%"></div></div></td>
      </tr>`).join("")}
    </tbody>
  </table>`;
}

function renderRankBars(rows, keyField) {
  if (!rows.length) return `<div class="muted">데이터 없음</div>`;
  const max = Math.max(...rows.map(r => r.count), 1);
  return `<table>
    <tbody>${rows.map(r => `
      <tr class="no-hover">
        <td style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><code style="font-size:11px">${escapeHtml(r[keyField])}</code></td>
        <td style="width:60px;text-align:right">${r.count}</td>
        <td style="width:50%"><div style="height:6px;background:var(--bg-elev-2)"><div style="height:100%;background:var(--text);width:${(r.count/max*100).toFixed(1)}%"></div></div></td>
      </tr>`).join("")}
    </tbody>
  </table>`;
}

function renderPieList(obj) {
  const entries = Object.entries(obj).sort(([,a],[,b]) => b-a);
  if (!entries.length) return `<div class="muted">데이터 없음</div>`;
  const total = entries.reduce((s, [, c]) => s + c, 0);
  return entries.map(([k, c]) => `
    <div style="display:flex;align-items:center;gap:8px;margin:4px 0">
      <div style="flex:1;font-size:12px">${escapeHtml(k)}</div>
      <div style="font-family:var(--mono);font-size:11px;color:var(--text-dim);width:50px;text-align:right">${(c/total*100).toFixed(0)}%</div>
      <div style="width:80px"><div style="height:6px;background:var(--bg-elev-2)"><div style="height:100%;background:var(--text);width:${(c/total*100).toFixed(1)}%"></div></div></div>
      <div style="font-family:var(--mono);font-size:11px;width:30px;text-align:right">${c}</div>
    </div>
  `).join("");
}

function escapeHtml(s) {
  return String(s || "").replace(/[&<>"']/g, c => (
    {"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]
  ));
}
