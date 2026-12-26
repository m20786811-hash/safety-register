/* سجل السلامة والصحة المهنية — تطبيق الميدان */
(function () {
'use strict';

var CFG = window.SAFETY_CONFIG || {};
var SKEY = 'safety_session';
var session = null, profile = null, refs = null, signedCache = {};

/* ---------- أدوات ---------- */
function $(s, r) { return (r || document).querySelector(s); }
function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function toast(msg, ms) {
  var t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(t._h); t._h = setTimeout(function () { t.hidden = true; }, ms || 2600);
}
function fmtDate(d) {
  if (!d) return '—';
  var p = String(d).slice(0, 10).split('-');
  return p[2] + '/' + p[1] + '/' + p[0];
}
function today() { return new Date().toISOString().slice(0, 10); }
function daysAgo(n) { var d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); }

/* ---------- التخزين ---------- */
function loadSession() {
  var raw = localStorage.getItem(SKEY) || sessionStorage.getItem(SKEY);
  if (raw) { try { session = JSON.parse(raw); } catch (e) { session = null; } }
}
function saveSession(s, keep) {
  session = s;
  if (keep) { localStorage.setItem(SKEY, JSON.stringify(s)); sessionStorage.removeItem(SKEY); }
  else { sessionStorage.setItem(SKEY, JSON.stringify(s)); localStorage.removeItem(SKEY); }
}
function clearSession() {
  session = null; profile = null;
  localStorage.removeItem(SKEY); sessionStorage.removeItem(SKEY);
}

/* ---------- الاتصال ---------- */
function arHttp(data, status) {
  var m = (data && (data.message || data.error_description || data.msg || data.error)) || '';
  if (/invalid login credentials|invalid_grant/i.test(m)) return 'رقم العامل أو الباسورد غلط';
  if (/password.*(least|short)|weak/i.test(m)) return 'الباسورد قصير، لازم ٦ حروف أو أرقام على الأقل';
  if (/user already registered|already been registered/i.test(m)) return 'رقم العامل ده متسجل قبل كده';
  if (/permission denied|row-level security|violates row-level/i.test(m)) return 'مش مسموح بالعملية دي';
  if (/duplicate key|already exists|unique/i.test(m)) return 'البيانات دي موجودة قبل كده';
  if (status === 401) return 'انتهت الجلسة، سجّل الدخول تاني';
  if (status === 0 || status >= 500) return 'مشكلة في الاتصال بالسيرفر، جرّب تاني';
  return m || 'حصل خطأ، جرّب تاني';
}

function authPost(path, body) {
  return fetch(CFG.url + path, {
    method: 'POST',
    headers: { apikey: CFG.anon, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }).then(function (r) {
    return r.json().catch(function () { return {}; }).then(function (d) {
      if (!r.ok) throw new Error(arHttp(d, r.status));
      return d;
    });
  });
}

function refresh() {
  if (!session || !session.refresh_token) return Promise.resolve(false);
  var keep = !!localStorage.getItem(SKEY);
  return authPost('/auth/v1/token?grant_type=refresh_token', { refresh_token: session.refresh_token })
    .then(function (d) {
      saveSession({ access_token: d.access_token, refresh_token: d.refresh_token, expires_at: Date.now() + (d.expires_in || 3600) * 1000 }, keep);
      return true;
    }).catch(function () { clearSession(); return false; });
}

function api(path, opt) {
  opt = opt || {};
  var method = opt.method || 'GET';
  var headers = Object.assign({ apikey: CFG.anon }, opt.headers || {});
  var body = opt.body;
  if (session && session.access_token) headers.Authorization = 'Bearer ' + session.access_token;
  if (body !== undefined && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  return fetch(CFG.url + path, { method: method, headers: headers, body: body }).then(function (r) {
    if (r.status === 401 && session && session.refresh_token) {
      return refresh().then(function (ok) {
        if (!ok) { go('#/login'); throw new Error('انتهت الجلسة، سجّل الدخول تاني'); }
        return api(path, opt);
      });
    }
    return r.text().then(function (txt) {
      var data = null;
      if (txt) { try { data = JSON.parse(txt); } catch (e) { data = txt; } }
      if (!r.ok) throw new Error(arHttp(data, r.status));
      return data;
    });
  });
}

function countOf(path) {
  return fetch(CFG.url + path, {
    headers: { apikey: CFG.anon, Authorization: 'Bearer ' + session.access_token, Prefer: 'count=exact', Range: '0-0', 'Range-Unit': 'items' }
  }).then(function (r) {
    var cr = r.headers.get('Content-Range') || '';
    var total = cr.split('/')[1];
    return total ? parseInt(total, 10) : 0;
  }).catch(function () { return 0; });
}

/* ---------- دالة الحسابات ---------- */
function fn(action, payload) {
  var headers = { apikey: CFG.anon, 'Content-Type': 'application/json' };
  if (session && session.access_token) headers.Authorization = 'Bearer ' + session.access_token;
  return fetch(CFG.url + '/functions/v1/account', {
    method: 'POST', headers: headers, body: JSON.stringify(Object.assign({ action: action }, payload || {}))
  }).then(function (r) {
    return r.json().catch(function () { return {}; }).then(function (d) {
      if (!r.ok) throw new Error(d.message || arHttp(d, r.status));
      return d;
    });
  });
}

/* ---------- الجلسة والحساب ---------- */
function loadProfile() {
  var uid = session && session.access_token ? jwtSub(session.access_token) : null;
  if (!uid) return Promise.reject(new Error('جلسة غير صالحة'));
  return api('/rest/v1/profiles?select=*&id=eq.' + uid).then(function (rows) {
    profile = rows && rows[0] ? rows[0] : null;
    return profile;
  });
}
function jwtSub(t) {
  try {
    var p = t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(decodeURIComponent(escape(atob(p)))).sub;
  } catch (e) { return null; }
}
function signIn(emp, pw, keep) {
  return authPost('/auth/v1/token?grant_type=password', { email: emp + '@safety.local', password: pw })
    .then(function (d) {
      saveSession({ access_token: d.access_token, refresh_token: d.refresh_token, expires_at: Date.now() + (d.expires_in || 3600) * 1000 }, keep);
      return loadProfile();
    });
}
function logout() { clearSession(); go('#/login'); }

/* ---------- التنقل ---------- */
function go(hash) { if (location.hash === hash) { render(); } else { location.hash = hash; } }
function route() {
  var h = location.hash || '#/';
  if (!session) {
    if (h === '#/setup' || h === '#/first' || h === '#/forgot') return render();
    return go('#/login');
  }
  if (!profile) { clearSession(); return go('#/login'); }
  if (profile && !profile.active) {
    return screen(function () {
      return '<div class="card center"><h2>حسابك لسه مش مفعّل</h2><p class="muted">كلّم المسؤول عن السلامة عشان يفعّل حسابك.</p><button class="btn ghost" id="lo">تسجيل خروج</button></div>';
    }, 'حسابك', false, function () { $('#lo').onclick = logout; });
  }
  if (profile && profile.must_set_password && h !== '#/first') return go('#/first');
  if (h === '#/login') return go('#/');
  return render();
}
window.addEventListener('hashchange', route);

/* ---------- الهيكل العام ---------- */
function screen(html, title, showTabs, after) {
  var bootEl = $('#boot'); if (bootEl) bootEl.hidden = true;
  $('#topbar').hidden = false;
  $('#title').textContent = title || 'سجل السلامة';
  $('#main').innerHTML = typeof html === 'function' ? html() : html;
  $('#tabbar').hidden = !showTabs;
  $('#tabAdmin').hidden = !(profile && profile.role === 'admin');
  $('#btnMenu').hidden = !session;
  $('#btnBack').hidden = !(session && (location.hash.indexOf('#/item/') === 0 || location.hash.indexOf('#/itemnew') === 0 || location.hash === '#/me'));
  var tab = location.hash.split('/')[1] || '';
  $$('#tabbar a').forEach(function (a) { a.classList.toggle('active', a.getAttribute('data-tab') === tab); });
  window.scrollTo(0, 0);
  if (after) after();
}

function loading() {
  $('#main').innerHTML = '<div class="boot"><div class="spinner"></div><p>جاري التحميل…</p></div>';
}

function fail(e, retry) {
  $('#main').innerHTML = '<div class="card"><div class="err">' + esc(e.message || 'حصل خطأ') + '</div>' +
    '<button class="btn ghost" id="retry">جرّب تاني</button></div>';
  if (retry) $('#retry').onclick = retry;
}

/* ---------- المرجعية (قطاعات/فروع/مباني/أنواع) ---------- */
function loadRefs() {
  if (refs) return Promise.resolve(refs);
  return Promise.all([
    api('/rest/v1/sectors?select=*&order=sort_order.asc,name.asc'),
    api('/rest/v1/branches?select=*&order=name.asc'),
    api('/rest/v1/buildings?select=*&order=name.asc'),
    api('/rest/v1/item_types?select=*&order=sort_order.asc')
  ]).then(function (r) {
    refs = { sectors: r[0] || [], branches: r[1] || [], buildings: r[2] || [], types: r[3] || [] };
    return refs;
  });
}

/* ---------- شاشة الدخول ---------- */
function renderLogin() {
  screen(function () {
    return '<div class="brand-head"><div class="logo">🛡️</div><h1>سجل السلامة والصحة المهنية</h1><p>شركة توزيع كهرباء جنوب الدلتا</p></div>' +
      '<form class="card" id="f">' +
      '<div id="e"></div>' +
      '<div class="field"><label for="emp">رقم العامل</label><input id="emp" inputmode="numeric" autocomplete="username" placeholder="مثال: 12345" required></div>' +
      '<div class="field"><label for="pw">الباسورد</label><input id="pw" type="password" autocomplete="current-password" required></div>' +
      '<label class="row small" style="margin:2px 0 14px"><input type="checkbox" id="keep" checked style="width:auto"> <span>حفظ تسجيل الدخول على الجهاز</span></label>' +
      '<button class="btn" id="go" type="submit">دخول</button>' +
      '<button class="linkbtn" type="button" id="first">أول دخول ليّ (لسه محددتش باسورد)</button>' +
      '<button class="linkbtn" type="button" id="forgot">نسيت الباسورد</button>' +
      '</form>';
  }, 'الدخول', false, function () {
    $('#f').onsubmit = function (ev) {
      ev.preventDefault();
      var emp = $('#emp').value.trim(), pw = $('#pw').value;
      if (!emp || !pw) return;
      var btn = $('#go'); btn.disabled = true; btn.textContent = 'جاري الدخول…';
      signIn(emp, pw, $('#keep').checked).then(function () {
        refs = null;
        if (profile && !profile.active) return route();
        if (profile && profile.must_set_password) return go('#/first');
        go('#/');
      }).catch(function (e) {
        $('#e').innerHTML = '<div class="err">' + esc(e.message) + '</div>';
        btn.disabled = false; btn.textContent = 'دخول';
      });
    };
    $('#first').onclick = function () { go('#/first'); };
    $('#forgot').onclick = function () { go('#/forgot'); };
  });
}

/* ---------- أول تشغيل: إنشاء حساب الأدمن ---------- */
function renderSetup() {
  screen(function () {
    return '<div class="brand-head"><div class="logo">🛡️</div><h1>أول تشغيل</h1><p>مفيش حسابات على النظام — أنشئ حساب المسؤول</p></div>' +
      '<form class="card" id="f"><div id="e"></div>' +
      '<div class="field"><label for="emp">رقم عاملك</label><input id="emp" inputmode="numeric" required></div>' +
      '<div class="field"><label for="nm">اسمك</label><input id="nm" required></div>' +
      '<div class="field"><label for="pw">اختار باسورد (٦ حروف أو أرقام على الأقل)</label><input id="pw" type="password" required minlength="6"></div>' +
      '<div class="field"><label for="pw2">تأكيد الباسورد</label><input id="pw2" type="password" required minlength="6"></div>' +
      '<button class="btn" id="go" type="submit">إنشاء حساب المسؤول</button></form>';
  }, 'أول تشغيل', false, function () {
    $('#f').onsubmit = function (ev) {
      ev.preventDefault();
      var emp = $('#emp').value.trim(), nm = $('#nm').value.trim(), pw = $('#pw').value, pw2 = $('#pw2').value;
      if (pw.length < 6) return ($('#e').innerHTML = '<div class="err">الباسورد لازم ٦ حروف أو أرقام على الأقل</div>');
      if (pw !== pw2) return ($('#e').innerHTML = '<div class="err">الباسوردين مش زي بعض</div>');
      var btn = $('#go'); btn.disabled = true; btn.textContent = 'جاري الإنشاء…';
      fn('bootstrap', { employee_no: emp, full_name: nm, password: pw }).then(function () {
        return signIn(emp, pw, true);
      }).then(function () {
        toast('تم إنشاء حساب المسؤول');
        go('#/');
      }).catch(function (e) {
        $('#e').innerHTML = '<div class="err">' + esc(e.message) + '</div>';
        btn.disabled = false; btn.textContent = 'إنشاء حساب المسؤول';
      });
    };
  });
}

/* ---------- أول دخول: تحديد الباسورد ---------- */
function renderFirst() {
  var step = 1, emp = '';
  function draw() {
    screen(function () {
      if (step === 1) {
        return '<div class="card"><h2>أول دخول</h2><p class="muted small">اكتب رقم عاملك عشان تحدد باسوردك.</p><div id="e"></div>' +
          '<div class="field"><label for="emp">رقم العامل</label><input id="emp" inputmode="numeric" required></div>' +
          '<button class="btn" id="go">التالي</button><button class="linkbtn" id="back">رجوع للدخول</button></div>';
      }
      return '<div class="card"><h2>اختار باسوردك</h2><p class="muted small">رقم العامل: ' + esc(emp) + '</p><div id="e"></div>' +
        '<div class="field"><label for="pw">الباسورد الجديد</label><input id="pw" type="password" minlength="6" required></div>' +
        '<div class="field"><label for="pw2">تأكيد الباسورد</label><input id="pw2" type="password" minlength="6" required></div>' +
        '<button class="btn" id="go">حفظ ودخول</button></div>';
    }, 'أول دخول', false, function () {
      if (step === 1) {
        $('#back').onclick = function () { logout(); };
        $('#go').onclick = function () {
          emp = $('#emp').value.trim();
          if (!emp) return;
          var b = $('#go'); b.disabled = true; b.textContent = 'جاري التحقق…';
          fn('first', { employee_no: emp }).then(function (d) {
            return authPost('/auth/v1/verify', { type: 'magiclink', token_hash: d.token_hash });
          }).then(function (d) {
            saveSession({ access_token: d.access_token, refresh_token: d.refresh_token, expires_at: Date.now() + (d.expires_in || 3600) * 1000 }, false);
            step = 2; draw();
          }).catch(function (e) {
            $('#e').innerHTML = '<div class="err">' + esc(e.message) + '</div>';
            b.disabled = false; b.textContent = 'التالي';
          });
        };
      } else {
        $('#go').onclick = function () {
          var pw = $('#pw').value, pw2 = $('#pw2').value;
          if (pw.length < 6) return ($('#e').innerHTML = '<div class="err">الباسورد لازم ٦ حروف أو أرقام على الأقل</div>');
          if (pw !== pw2) return ($('#e').innerHTML = '<div class="err">الباسوردين مش زي بعض</div>');
          var b = $('#go'); b.disabled = true; b.textContent = 'جاري الحفظ…';
          fetch(CFG.url + '/auth/v1/user', {
            method: 'PUT',
            headers: { apikey: CFG.anon, Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json' },
            body: JSON.stringify({ password: pw })
          }).then(function (r) {
            if (!r.ok) return r.json().then(function (d) { throw new Error(arHttp(d, r.status)); });
            return api('/rest/v1/rpc/mark_password_set', { method: 'POST', body: {} });
          }).then(function () {
            return loadProfile();
          }).then(function () {
            var keep = confirm('تحفظ تسجيل الدخول على الجهاز؟');
            var cur = session; saveSession(cur, keep);
            toast('تم، أهلاً بيك');
            go('#/');
          }).catch(function (e) {
            $('#e').innerHTML = '<div class="err">' + esc(e.message) + '</div>';
            b.disabled = false; b.textContent = 'حفظ ودخول';
          });
        };
      }
    });
  }
  draw();
}

/* ---------- نسيت الباسورد ---------- */
function renderForgot() {
  screen(function () {
    return '<div class="card"><h2>نسيت الباسورد</h2><p class="muted small">ابعت طلب للمسؤول وهيعمل لك إعادة تعيين، وبعدها تحدد باسورد جديد.</p><div id="e"></div>' +
      '<div class="field"><label for="emp">رقم العامل</label><input id="emp" inputmode="numeric" required></div>' +
      '<div class="field"><label for="nt">ملاحظة (اختياري)</label><input id="nt" placeholder="اسمك مثلًا"></div>' +
      '<button class="btn" id="go">ابعت الطلب</button><button class="linkbtn" id="back">رجوع للدخول</button></div>';
  }, 'نسيت الباسورد', false, function () {
    $('#back').onclick = function () { go('#/login'); };
    $('#go').onclick = function () {
      var emp = $('#emp').value.trim();
      if (!emp) return;
      var b = $('#go'); b.disabled = true; b.textContent = 'جاري الإرسال…';
      fetch(CFG.url + '/rest/v1/password_reset_requests', {
        method: 'POST',
        headers: { apikey: CFG.anon, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
        body: JSON.stringify({ employee_no: emp, note: $('#nt').value.trim() || null })
      }).then(function (r) {
        if (!r.ok) return r.text().then(function (t) { throw new Error(arHttp(t, r.status)); });
        $('#main').innerHTML = '<div class="card center"><div class="okbox">تم إرسال الطلب. كلّم المسؤول عشان يعمل إعادة التعيين.</div><button class="btn ghost" id="back">رجوع</button></div>';
        $('#back').onclick = function () { go('#/login'); };
      }).catch(function (e) {
        $('#e').innerHTML = '<div class="err">' + esc(e.message) + '</div>';
        b.disabled = false; b.textContent = 'ابعت الطلب';
      });
    };
  });
}

/* ---------- الرئيسية ---------- */
function renderHome() {
  loading();
  Promise.all([
    countOf('/rest/v1/v_items?select=id&active=eq.true&inspection_state=eq.overdue'),
    countOf('/rest/v1/v_items?select=id&active=eq.true&inspection_state=eq.due'),
    countOf('/rest/v1/v_items?select=id&active=eq.true&inspection_state=eq.ok'),
    api('/rest/v1/v_items?select=id,code,type_name,building_name,branch_name,city,location_detail,last_inspection,next_inspection,inspection_state&active=eq.true&inspection_state=in.(overdue,due)&order=last_inspection.asc.nullsfirst&limit=8')
  ]).then(function (r) {
    var late = r[0], due = r[1], ok = r[2], list = r[3] || [];
    screen(function () {
      var rows = list.map(function (it) {
        return '<a class="item-card" href="#/item/' + it.id + '"><div class="t"><div><div class="code">' + esc(it.type_name) + ' ' + esc(it.code) + '</div>' +
          '<div class="loc">' + esc(it.building_name) + ' — ' + esc(it.branch_name) + '</div></div>' + stateChip(it.inspection_state) + '</div>' +
          '<div class="meta small muted"><span>آخر فحص: ' + fmtDate(it.last_inspection) + '</span></div></a>';
      }).join('');
      return '<div class="stats">' +
        '<div class="stat late"><b>' + late + '</b><span>متأخر</span></div>' +
        '<div class="stat due"><b>' + due + '</b><span>مطلوب الشهر ده</span></div>' +
        '<div class="stat ok"><b>' + ok + '</b><span>مستوفي</span></div></div>' +
        '<div class="row" style="gap:8px;margin-bottom:14px">' +
        '<button class="btn soft sm" id="goItems" style="flex:1">كل العناصر</button>' +
        '<button class="btn sm" id="goAdd" style="flex:1">+ عنصر جديد</button></div>' +
        '<button class="btn ghost" id="goRound" style="margin-bottom:14px">نموذج مرور جديد</button>' +
        '<div class="card"><h2>محتاج فحص</h2>' + (rows ? '<div class="list">' + rows + '</div>' : '<div class="empty">مفيش حاجة مستحقة — تمام 👌</div>') + '</div>';
    }, 'سجل السلامة', true, function () {
      $('#goItems').onclick = function () { go('#/items'); };
      $('#goAdd').onclick = function () { go('#/itemnew'); };
      $('#goRound').onclick = function () { go('#/round'); };
    });
  }).catch(function (e) { fail(e, renderHome); });
}

function stateChip(s) {
  if (s === 'overdue') return '<span class="chip late">متأخر</span>';
  if (s === 'due') return '<span class="chip due">مطلوب</span>';
  if (s === 'ok') return '<span class="chip ok">مستوفي</span>';
  return '<span class="chip">—</span>';
}

/* ---------- العناصر ---------- */
var filters = { sector: '', branch: '', city: '', type: '', state: '', q: '' };
var itemsCache = [];

function renderItems() {
  loading();
  loadRefs().then(function () {
    return fetchItems();
  }).then(function (list) {
    itemsCache = list;
    drawItems();
  }).catch(function (e) { fail(e, renderItems); });
}

function fetchItems() {
  var q = '/rest/v1/v_items?select=*&active=eq.true';
  if (filters.sector) q += '&sector_id=eq.' + filters.sector;
  if (filters.branch) q += '&branch_id=eq.' + filters.branch;
  if (filters.city) q += '&city=eq.' + encodeURIComponent(filters.city);
  if (filters.type) q += '&type_code=eq.' + filters.type;
  if (filters.state) q += '&inspection_state=eq.' + filters.state;
  if (filters.q) q += '&or=(code.ilike.*' + encodeURIComponent(filters.q) + '*,location_detail.ilike.*' + encodeURIComponent(filters.q) + '*,building_name.ilike.*' + encodeURIComponent(filters.q) + '*)';
  q += '&order=last_inspection.asc.nullsfirst&limit=60';
  return api(q);
}

function drawItems() {
  var cities = {};
  refs.branches.forEach(function (b) { cities[b.city] = 1; });
  var branchOpts = refs.branches.filter(function (b) { return !filters.sector || b.sector_id === filters.sector; });
  screen(function () {
    var rows = itemsCache.map(function (it) {
      return '<a class="item-card" href="#/item/' + it.id + '"><div class="t"><div><div class="code">' + esc(it.type_name) + ' ' + esc(it.code) + '</div>' +
        '<div class="loc">' + esc(it.location_detail) + '</div>' +
        '<div class="loc">' + esc(it.building_name) + ' — ' + esc(it.branch_name) + ' (' + esc(it.city) + ')</div></div>' + stateChip(it.inspection_state) + '</div>' +
        '<div class="meta small muted"><span>آخر فحص: ' + fmtDate(it.last_inspection) + '</span><span class="tag">' + esc(it.type_name) + '</span></div></a>';
    }).join('');
    return '<div class="filters">' +
      '<select id="fSector"><option value="">كل القطاعات</option>' + refs.sectors.map(function (s) { return '<option value="' + s.id + '"' + (filters.sector === s.id ? ' selected' : '') + '>' + esc(s.name) + '</option>'; }).join('') + '</select>' +
      '<select id="fBranch"><option value="">كل الفروع</option>' + branchOpts.map(function (b) { return '<option value="' + b.id + '"' + (filters.branch === b.id ? ' selected' : '') + '>' + esc(b.name) + '</option>'; }).join('') + '</select>' +
      '<select id="fCity"><option value="">كل المدن</option>' + Object.keys(cities).sort().map(function (c) { return '<option value="' + esc(c) + '"' + (filters.city === c ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('') + '</select>' +
      '<select id="fType"><option value="">كل الأنواع</option>' + refs.types.map(function (t) { return '<option value="' + t.code + '"' + (filters.type === t.code ? ' selected' : '') + '>' + esc(t.name_ar) + '</option>'; }).join('') + '</select>' +
      '<select id="fState"><option value="">كل الحالات</option><option value="overdue"' + (filters.state === 'overdue' ? ' selected' : '') + '>متأخر</option><option value="due"' + (filters.state === 'due' ? ' selected' : '') + '>مطلوب الشهر ده</option><option value="ok"' + (filters.state === 'ok' ? ' selected' : '') + '>مستوفي</option></select>' +
      '<input id="fq" class="wide" placeholder="دوّر بالكود أو الموقع أو المبنى" value="' + esc(filters.q) + '">' +
      '</div>' +
      '<div class="row between small muted" style="margin-bottom:8px"><span>' + itemsCache.length + ' عنصر</span><button class="linkbtn" id="reset">مسح الفلاتر</button></div>' +
      (rows ? '<div class="list">' + rows + '</div>' : '<div class="empty">مفيش عناصر بالفلاتر دي</div>') +
      '<button class="fab" id="add">+ عنصر</button>';
  }, 'العناصر', true, function () {
    function apply() { renderItems(); }
    $('#fSector').onchange = function () { filters.sector = this.value; filters.branch = ''; apply(); };
    $('#fBranch').onchange = function () { filters.branch = this.value; apply(); };
    $('#fCity').onchange = function () { filters.city = this.value; apply(); };
    $('#fType').onchange = function () { filters.type = this.value; apply(); };
    $('#fState').onchange = function () { filters.state = this.value; apply(); };
    var t = null;
    $('#fq').oninput = function () {
      var v = this.value;
      clearTimeout(t);
      t = setTimeout(function () { filters.q = v.trim(); apply(); }, 400);
    };
    $('#reset').onclick = function () { filters = { sector: '', branch: '', city: '', type: '', state: '', q: '' }; renderItems(); };
    $('#add').onclick = function () { go('#/itemnew'); };
  });
}

/* ---------- صفحة العنصر ---------- */
function signed(bucket, path) {
  if (!path) return Promise.resolve(null);
  var key = bucket + '/' + path;
  if (signedCache[key]) return Promise.resolve(signedCache[key]);
  return api('/storage/v1/object/sign/' + bucket + '/' + path, { method: 'POST', body: { expiresIn: 3600 } })
    .then(function (d) {
      var u = CFG.url + '/storage/v1' + d.signedURL;
      signedCache[key] = u;
      return u;
    }).catch(function () { return null; });
}

function renderItem(id) {
  loading();
  Promise.all([
    api('/rest/v1/v_items?select=*&id=eq.' + id),
    api('/rest/v1/inspections?select=*,by:profiles!inspections_inspected_by_fkey(full_name)&item_id=eq.' + id + '&order=inspected_on.desc&limit=24'),
    api('/rest/v1/notes?select=*&item_id=eq.' + id + '&order=created_at.desc&limit=20')
  ]).then(function (r) {
    var it = (r[0] || [])[0];
    if (!it) throw new Error('العنصر مش موجود');
    var insp = r[1] || [], notes = r[2] || [];
    return signed('item-photos', it.photo_path).then(function (img) {
      screen(function () {
        var inspRows = insp.map(function (x) {
          return '<div class="tree-node"><div><div class="nm">' + fmtDate(x.inspected_on) + '</div>' +
            '<div class="sub">' + esc((x.by && x.by.full_name) || '—') + '</div></div>' +
            '<span class="chip ' + (x.result === 'maintenance' ? 'due' : x.result === 'out_of_service' ? 'late' : 'ok') + '">' + esc(statusText(x.result)) + '</span></div>';
        }).join('');
        var noteRows = notes.map(function (n) {
          return '<div class="tree-node"><div><div class="nm">' + esc((n.body || 'ملاحظة بالصوت/الصورة').slice(0, 90)) + '</div>' +
            '<div class="sub">' + fmtDate(n.created_at) + (n.voice_path ? ' · تسجيل صوتي' : '') + (n.photo_paths && n.photo_paths.length ? ' · صورة' : '') + '</div></div>' +
            '<span class="chip ' + (n.status === 'approved' ? 'ok' : 'due') + '">' + (n.status === 'approved' ? 'معتمدة' : 'مفتوحة') + '</span></div>';
        }).join('');
        return '<div class="card">' +
          (img ? '<img class="photo" src="' + esc(img) + '" alt="صورة العنصر">' : '<div class="photo-empty">مفيش صورة</div>') +
          '<div class="row between" style="margin-top:12px"><div><div style="font-size:17px;font-weight:700">' + esc(it.type_name) + ' ' + esc(it.code) + '</div>' +
          '<div class="muted small">' + esc(it.location_detail) + '</div></div>' + stateChip(it.inspection_state) + '</div>' +
          '<div class="sep"></div>' +
          '<div class="small"><div>المبنى: <b>' + esc(it.building_name) + '</b></div><div>الفرع: <b>' + esc(it.branch_name) + '</b> — ' + esc(it.city) + '</div>' +
          '<div>القطاع: <b>' + esc(it.sector_name) + '</b></div>' +
          '<div>آخر فحص: <b>' + fmtDate(it.last_inspection) + '</b></div>' +
          '<div>الفحص الجاي: <b>' + (it.next_inspection ? fmtDate(it.next_inspection) : 'الشهر ده') + '</b></div>' +
          '<div>الحالة: <b>' + esc(statusText(it.status)) + '</b></div>' +
          (it.notes ? '<div style="margin-top:6px">ملاحظات: ' + esc(it.notes) + '</div>' : '') + '</div>' +
          '<div class="row" style="gap:8px;margin-top:12px"><button class="btn sm" id="addInsp" style="flex:1">تسجيل فحص</button>' +
          '<button class="btn ghost sm" id="edit" style="flex:1">تعديل البيانات</button></div>' +
          '<button class="btn ghost sm" id="addNote" style="width:100%;margin-top:8px">+ ملاحظة (صورة / تسجيل صوتي)</button></div>' +
          '<div class="card"><h2>سجل الفحوصات</h2>' + (inspRows || '<div class="empty">مفيش فحوصات متسجلة</div>') + '</div>' +
          '<div class="card"><h2>الملاحظات</h2>' + (noteRows || '<div class="empty">مفيش ملاحظات</div>') + '</div>';
      }, 'تفاصيل العنصر', true, function () {
        $('#edit').onclick = function () { go('#/item/' + it.id + '/edit'); };
        $('#addInsp').onclick = function () { doInspection(it); };
        $('#addNote').onclick = function () { noteSheet(it, null, function () { renderItem(it.id); }); };
      });
    });
  }).catch(function (e) { fail(e, function () { renderItem(id); }); });
}

function statusText(s) {
  if (s === 'maintenance') return 'يحتاج صيانة';
  if (s === 'out_of_service') return 'خارج الخدمة';
  return 'سليم';
}

function doInspection(it) {
  var body = '<h2>تسجيل فحص</h2><p class="muted small">' + esc(it.type_name) + ' ' + esc(it.code) + '</p><div id="e"></div>' +
    '<div class="field"><label for="dt">تاريخ الفحص</label><input id="dt" type="date" value="' + today() + '" max="' + today() + '"></div>' +
    '<div class="field"><label for="res">النتيجة</label><select id="res"><option value="ok">سليم</option><option value="maintenance">يحتاج صيانة</option><option value="out_of_service">خارج الخدمة</option></select></div>' +
    '<button class="btn" id="save">حفظ الفحص</button>';
  openSheet(body, function () {
    $('#save').onclick = function () {
      var b = $('#save'); b.disabled = true; b.textContent = 'جاري الحفظ…';
      api('/rest/v1/inspections', {
        method: 'POST',
        body: { item_id: it.id, inspected_on: $('#dt').value || today(), result: $('#res').value, inspected_by: profile.id },
        headers: { Prefer: 'return=minimal' }
      }).then(function () {
        closeSheet(); toast('تم تسجيل الفحص');
        renderItem(it.id);
      }).catch(function (e) {
        $('#e').innerHTML = '<div class="err">' + esc(e.message) + '</div>';
        b.disabled = false; b.textContent = 'حفظ الفحص';
      });
    };
  });
}

function openSheet(html, after) {
  $('#sheetBody').innerHTML = html;
  $('#sheet').hidden = false;
  $('#sheet').onclick = function (ev) { if (ev.target.id === 'sheet') closeSheet(); };
  if (after) after();
}
function closeSheet() { $('#sheet').hidden = true; $('#sheetBody').innerHTML = ''; }

/* ---------- إضافة/تعديل عنصر ---------- */
function renderItemForm(id) {
  loading();
  loadRefs().then(function () {
    if (!id) return null;
    return api('/rest/v1/items?select=*&id=eq.' + id).then(function (r) { return (r || [])[0]; });
  }).then(function (it) {
    var isNew = !it;
    it = it || { code: '', type_code: refs.types[0] ? refs.types[0].code : '', location_detail: '', status: 'ok', notes: '', last_inspection: '', building_id: '' };
    var selBuilding = refs.buildings.filter(function (b) { return b.id === it.building_id; })[0];
    var selBranch = selBuilding ? selBuilding.branch_id : '';
    var selSector = selBranch ? (refs.branches.filter(function (b) { return b.id === selBranch; })[0] || {}).sector_id : '';
    var photoBlob = null, photoUrl = it.photo_path ? null : null;

    function options() {
      return refs.sectors.map(function (s) {
        return '<option value="' + s.id + '"' + (selSector === s.id ? ' selected' : '') + '>' + esc(s.name) + '</option>';
      }).join('');
    }
    function branchOptions(sectorId) {
      return refs.branches.filter(function (b) { return !sectorId || b.sector_id === sectorId; })
        .map(function (b) { return '<option value="' + b.id + '"' + (selBranch === b.id ? ' selected' : '') + '>' + esc(b.name) + ' — ' + esc(b.city) + '</option>'; }).join('');
    }
    function buildingOptions(branchId) {
      return refs.buildings.filter(function (b) { return !branchId || b.branch_id === branchId; })
        .map(function (b) { return '<option value="' + b.id + '"' + (it.building_id === b.id ? ' selected' : '') + '>' + esc(b.name) + '</option>'; }).join('');
    }

    screen(function () {
      return '<form class="card" id="f"><div id="e"></div>' +
        '<div class="field"><label for="code">كود العنصر</label><input id="code" required value="' + esc(it.code) + '"></div>' +
        '<div class="field"><label for="type">النوع</label><select id="type">' + refs.types.map(function (t) { return '<option value="' + t.code + '"' + (it.type_code === t.code ? ' selected' : '') + '>' + esc(t.name_ar) + '</option>'; }).join('') + '</select></div>' +
        '<div class="field"><label for="sec">القطاع</label><select id="sec"><option value="">— اختار —</option>' + options() + '</select></div>' +
        '<div class="field"><label for="br">الفرع</label><select id="br"><option value="">— اختار —</option>' + branchOptions(selSector) + '</select></div>' +
        '<div class="field"><label for="bd">المبنى / المقر</label><select id="bd"><option value="">— اختار —</option>' + buildingOptions(selBranch) + '</select>' +
        '<div class="hint">مش لاقي المبنى؟ ضيفه من شاشة «الهيكل».</div></div>' +
        '<div class="field"><label for="loc">الموقع بالتفصيل</label><input id="loc" required placeholder="مثال: الدور الأول — جانب السلم" value="' + esc(it.location_detail) + '"></div>' +
        '<div class="field"><label for="st">حالة العنصر</label><select id="st">' +
        '<option value="ok"' + (it.status === 'ok' ? ' selected' : '') + '>سليم</option>' +
        '<option value="maintenance"' + (it.status === 'maintenance' ? ' selected' : '') + '>يحتاج صيانة</option>' +
        '<option value="out_of_service"' + (it.status === 'out_of_service' ? ' selected' : '') + '>خارج الخدمة</option></select></div>' +
        '<div class="field"><label for="last">تاريخ آخر فحص (لو معروف)</label><input id="last" type="date" max="' + today() + '" value="' + (it.last_inspection || '') + '"></div>' +
        '<div class="field"><label for="nt">ملاحظات</label><textarea id="nt">' + esc(it.notes || '') + '</textarea></div>' +
        '<div class="field"><label for="ph">صورة العنصر</label><input id="ph" type="file" accept="image/*" capture="environment">' +
        '<div id="phPrev" class="hint">' + (it.photo_path ? 'فيه صورة محفوظة — اختيار صورة جديدة يستبدلها' : 'مفيش صورة') + '</div></div>' +
        '<button class="btn" id="save" type="submit">حفظ</button></form>';
    }, isNew ? 'عنصر جديد' : 'تعديل عنصر', false, function () {
      $('#sec').onchange = function () { $('#br').innerHTML = '<option value="">— اختار —</option>' + branchOptions(this.value); $('#bd').innerHTML = '<option value="">— اختار —</option>'; };
      $('#br').onchange = function () { $('#bd').innerHTML = '<option value="">— اختار —</option>' + buildingOptions(this.value); };
      $('#ph').onchange = function () {
        var f = this.files && this.files[0];
        if (!f) return;
        $('#phPrev').textContent = 'جاري تجهيز الصورة…';
        compressImage(f).then(function (blob) {
          photoBlob = blob;
          $('#phPrev').innerHTML = '<img src="' + URL.createObjectURL(blob) + '" style="width:100%;max-height:140px;object-fit:cover;border-radius:10px;margin-top:6px">';
        }).catch(function (e) { $('#phPrev').textContent = e.message; });
      };
      $('#f').onsubmit = function (ev) {
        ev.preventDefault();
        var payload = {
          code: $('#code').value.trim(),
          type_code: $('#type').value,
          building_id: $('#bd').value || null,
          location_detail: $('#loc').value.trim(),
          status: $('#st').value,
          last_inspection: $('#last').value || null,
          notes: $('#nt').value.trim() || null
        };
        if (!payload.code) return ($('#e').innerHTML = '<div class="err">اكتب كود العنصر</div>');
        if (!payload.building_id) return ($('#e').innerHTML = '<div class="err">اختار المبنى</div>');
        if (!payload.location_detail) return ($('#e').innerHTML = '<div class="err">اكتب الموقع بالتفصيل</div>');
        var btn = $('#save'); btn.disabled = true; btn.textContent = 'جاري الحفظ…';
        var chain = photoBlob ? uploadPhoto(photoBlob).then(function (path) { payload.photo_path = path; }) : Promise.resolve();
        chain.then(function () {
          if (isNew) {
            payload.created_by = profile.id;
            return api('/rest/v1/items?select=id', { method: 'POST', body: payload, headers: { Prefer: 'return=representation' } })
              .then(function (r) { return (r && r[0]) ? r[0].id : null; });
          }
          return api('/rest/v1/items?id=eq.' + it.id, { method: 'PATCH', body: payload, headers: { Prefer: 'return=minimal' } }).then(function () { return it.id; });
        }).then(function (newId) {
          toast(isNew ? 'تم إضافة العنصر' : 'تم حفظ التعديل');
          go(newId ? '#/item/' + newId : '#/items');
        }).catch(function (e) {
          $('#e').innerHTML = '<div class="err">' + esc(e.message) + '</div>';
          btn.disabled = false; btn.textContent = 'حفظ';
        });
      };
    });
  }).catch(function (e) { fail(e, function () { renderItemForm(id); }); });
}

function compressImage(file) {
  return new Promise(function (resolve, reject) {
    var img = new Image(), url = URL.createObjectURL(file);
    img.onload = function () {
      var maxW = 1280, scale = Math.min(1, maxW / img.width);
      var c = document.createElement('canvas');
      c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      c.toBlob(function (b) { URL.revokeObjectURL(url); b ? resolve(b) : reject(new Error('تعذر ضغط الصورة')); }, 'image/jpeg', 0.72);
    };
    img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('تعذر قراءة الصورة')); };
    img.src = url;
  });
}

function uploadPhoto(blob) {
  var path = new Date().toISOString().slice(0, 10) + '/' + (window.crypto && crypto.randomUUID ? crypto.randomUUID() : String(Date.now())) + '.jpg';
  return fetch(CFG.url + '/storage/v1/object/item-photos/' + path, {
    method: 'POST',
    headers: { apikey: CFG.anon, Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'image/jpeg', 'x-upsert': 'false' },
    body: blob
  }).then(function (r) {
    if (!r.ok) throw new Error('تعذر رفع الصورة، جرّب تاني');
    return path;
  });
}

/* ---------- الهيكل ---------- */
function renderStructure() {
  loading();
  loadRefs().then(function () { drawStructure(); }).catch(function (e) { fail(e, renderStructure); });
}

function drawStructure() {
  var r = refs;
  function sectorName(id) { var s = r.sectors.filter(function (x) { return x.id === id; })[0]; return s ? s.name : '—'; }
  function branchName(id) { var b = r.branches.filter(function (x) { return x.id === id; })[0]; return b ? b.name : '—'; }
  function countItems(kind, id) { return 0; }
  screen(function () {
    return '<div class="card"><div class="row between"><h2>القطاعات</h2><button class="btn sm soft" id="addSector">+ قطاع</button></div>' +
      (r.sectors.length ? r.sectors.map(function (s) {
        var nb = r.branches.filter(function (b) { return b.sector_id === s.id; }).length;
        return '<div class="tree-node"><div><div class="nm">' + esc(s.name) + '</div><div class="sub">' + nb + ' فرع</div></div></div>';
      }).join('') : '<div class="empty">مفيش قطاعات</div>') + '</div>' +
      '<div class="card"><div class="row between"><h2>الفروع</h2><button class="btn sm soft" id="addBranch">+ فرع</button></div>' +
      (r.branches.length ? r.branches.map(function (b) {
        var nbd = r.buildings.filter(function (x) { return x.branch_id === b.id; }).length;
        return '<div class="tree-node"><div><div class="nm">' + esc(b.name) + '</div><div class="sub">' + esc(sectorName(b.sector_id)) + ' — ' + esc(b.city) + ' — ' + nbd + ' مبنى</div></div></div>';
      }).join('') : '<div class="empty">مفيش فروع</div>') + '</div>' +
      '<div class="card"><div class="row between"><h2>المباني والمقرات</h2><button class="btn sm soft" id="addBuilding">+ مبنى</button></div>' +
      (r.buildings.length ? r.buildings.map(function (b) {
        return '<div class="tree-node"><div><div class="nm">' + esc(b.name) + '</div><div class="sub">' + esc(branchName(b.branch_id)) + (b.address ? ' — ' + esc(b.address) : '') + '</div></div></div>';
      }).join('') : '<div class="empty">مفيش مباني</div>') + '</div>';
  }, 'الهيكل', true, function () {
    $('#addSector').onclick = function () {
      openSheet('<h2>قطاع جديد</h2><div id="e"></div><div class="field"><label>اسم القطاع</label><input id="nm"></div><button class="btn" id="sv">حفظ</button>', function () {
        $('#sv').onclick = function () {
          var nm = $('#nm').value.trim(); if (!nm) return;
          api('/rest/v1/sectors', { method: 'POST', body: { name: nm }, headers: { Prefer: 'return=minimal' } })
            .then(function () { refs = null; closeSheet(); loadRefs().then(drawStructure); toast('تم'); })
            .catch(function (e) { $('#e').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; });
        };
      });
    };
    $('#addBranch').onclick = function () {
      if (!refs.sectors.length) return toast('ضيف قطاع الأول');
      openSheet('<h2>فرع جديد</h2><div id="e"></div>' +
        '<div class="field"><label>القطاع</label><select id="sec">' + refs.sectors.map(function (s) { return '<option value="' + s.id + '">' + esc(s.name) + '</option>'; }).join('') + '</select></div>' +
        '<div class="field"><label>اسم الفرع</label><input id="nm"></div>' +
        '<div class="field"><label>المدينة</label><input id="ct" list="cityList"><datalist id="cityList">' + Array.from(new Set(refs.branches.map(function (b) { return b.city; }))).map(function (c) { return '<option value="' + esc(c) + '">'; }).join('') + '</datalist></div>' +
        '<button class="btn" id="sv">حفظ</button>', function () {
        $('#sv').onclick = function () {
          var nm = $('#nm').value.trim(), ct = $('#ct').value.trim();
          if (!nm || !ct) return ($('#e').innerHTML = '<div class="err">اكتب اسم الفرع والمدينة</div>');
          api('/rest/v1/branches', { method: 'POST', body: { name: nm, city: ct, sector_id: $('#sec').value }, headers: { Prefer: 'return=minimal' } })
            .then(function () { refs = null; closeSheet(); loadRefs().then(drawStructure); toast('تم'); })
            .catch(function (e) { $('#e').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; });
        };
      });
    };
    $('#addBuilding').onclick = function () {
      if (!refs.branches.length) return toast('ضيف فرع الأول');
      openSheet('<h2>مبنى جديد</h2><div id="e"></div>' +
        '<div class="field"><label>الفرع</label><select id="br">' + refs.branches.map(function (b) { return '<option value="' + b.id + '">' + esc(b.name) + ' — ' + esc(b.city) + '</option>'; }).join('') + '</select></div>' +
        '<div class="field"><label>اسم المبنى / المقر</label><input id="nm"></div>' +
        '<div class="field"><label>العنوان (اختياري)</label><input id="ad"></div>' +
        '<button class="btn" id="sv">حفظ</button>', function () {
        $('#sv').onclick = function () {
          var nm = $('#nm').value.trim();
          if (!nm) return ($('#e').innerHTML = '<div class="err">اكتب اسم المبنى</div>');
          api('/rest/v1/buildings', { method: 'POST', body: { name: nm, branch_id: $('#br').value, address: $('#ad').value.trim() || null }, headers: { Prefer: 'return=minimal' } })
            .then(function () { refs = null; closeSheet(); loadRefs().then(drawStructure); toast('تم'); })
            .catch(function (e) { $('#e').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; });
        };
      });
    };
  });
}

/* ---------- الإدارة ---------- */
function renderAdmin() {
  loading();
  Promise.all([
    api('/rest/v1/profiles?select=*&order=created_at.asc'),
    api('/rest/v1/reviewer_scopes?select=*'),
    api('/rest/v1/password_reset_requests?select=*&handled=eq.false&order=created_at.desc'),
    loadRefs()
  ]).then(function (r) {
    var users = r[0] || [], scopes = r[1] || [], resets = r[2] || [];
    drawAdmin(users, scopes, resets);
  }).catch(function (e) { fail(e, renderAdmin); });
}

function drawAdmin(users, scopes, resets) {
  function scopeText(s) {
    if (!s.sector_id && !s.branch_id) return 'كل النظام';
    if (s.sector_id) { var sec = refs.sectors.filter(function (x) { return x.id === s.sector_id; })[0]; return 'قطاع ' + (sec ? sec.name : '—'); }
    var br = refs.branches.filter(function (x) { return x.id === s.branch_id; })[0];
    return 'فرع ' + (br ? br.name : '—');
  }
  screen(function () {
    var userRows = users.map(function (u) {
      var mine = scopes.filter(function (s) { return s.profile_id === u.id; });
      return '<div class="card" style="margin-bottom:10px"><div class="row between"><div><div class="nm" style="font-weight:700">' + esc(u.full_name || 'بدون اسم') + '</div>' +
        '<div class="small muted">رقم العامل: ' + esc(u.employee_no) + '</div></div>' +
        '<div style="text-align:left"><span class="chip ' + (u.active ? 'ok' : 'late') + '">' + (u.active ? 'مفعّل' : 'موقوف') + '</span> ' +
        '<span class="tag">' + (u.role === 'admin' ? 'أدمن' : 'زميل') + '</span></div></div>' +
        (mine.length ? '<div class="small muted" style="margin-top:6px">مراجع: ' + mine.map(scopeText).join(' · ') + '</div>' : '') +
        '<div class="row" style="gap:6px;margin-top:10px;flex-wrap:wrap">' +
        '<button class="btn sm soft" data-act="toggle" data-id="' + u.id + '" data-active="' + u.active + '">' + (u.active ? 'إيقاف' : 'تفعيل') + '</button>' +
        '<button class="btn sm soft" data-act="reset" data-id="' + u.id + '">إعادة تعيين الباسورد</button>' +
        '<button class="btn sm soft" data-act="reviewer" data-id="' + u.id + '">المراجعة</button>' +
        (u.id !== profile.id ? '<button class="btn sm soft" data-act="role" data-id="' + u.id + '" data-role="' + u.role + '">' + (u.role === 'admin' ? 'إلغاء الأدمن' : 'خليه أدمن') + '</button>' : '') +
        '</div></div>';
    }).join('');

    var resetRows = resets.map(function (x) {
      return '<div class="tree-node"><div><div class="nm">رقم العامل: ' + esc(x.employee_no) + '</div>' +
        '<div class="sub">' + fmtDate(x.created_at) + (x.note ? ' — ' + esc(x.note) : '') + '</div></div>' +
        '<button class="btn sm soft" data-done="' + x.id + '">تم</button></div>';
    }).join('');

    return '<div class="card"><div class="row between"><h2>الزملاء</h2><button class="btn sm" id="addUser">+ زميل</button></div>' +
      (userRows || '<div class="empty">مفيش حسابات</div>') + '</div>' +
      '<div class="card"><h2>طلبات استرجاع الباسورد</h2>' + (resetRows || '<div class="empty">مفيش طلبات</div>') + '</div>';
  }, 'الإدارة', true, function () {
    $('#addUser').onclick = function () {
      openSheet('<h2>زميل جديد</h2><p class="muted small">هيدخل أول مرة برقم العامل ويحدد باسورده بنفسه.</p><div id="e"></div>' +
        '<div class="field"><label>رقم العامل</label><input id="emp" inputmode="numeric"></div>' +
        '<div class="field"><label>الاسم</label><input id="nm"></div>' +
        '<div class="field"><label>الدور</label><select id="rl"><option value="member">زميل</option><option value="admin">أدمن</option></select></div>' +
        '<button class="btn" id="sv">إنشاء الحساب</button>', function () {
        $('#sv').onclick = function () {
          var emp = $('#emp').value.trim(), nm = $('#nm').value.trim();
          if (!emp || !nm) return ($('#e').innerHTML = '<div class="err">اكتب رقم العامل والاسم</div>');
          var b = $('#sv'); b.disabled = true; b.textContent = 'جاري الإنشاء…';
          fn('create', { employee_no: emp, full_name: nm, role: $('#rl').value })
            .then(function () { closeSheet(); toast('تم إنشاء الحساب — الزميل يدخل ويحدد باسورده'); renderAdmin(); })
            .catch(function (e) { $('#e').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; b.disabled = false; b.textContent = 'إنشاء الحساب'; });
        };
      });
    };

    $$('[data-act="toggle"]').forEach(function (btn) {
      btn.onclick = function () {
        var active = btn.getAttribute('data-active') === 'true';
        api('/rest/v1/profiles?id=eq.' + btn.getAttribute('data-id'), { method: 'PATCH', body: { active: !active }, headers: { Prefer: 'return=minimal' } })
          .then(function () { toast(active ? 'تم إيقاف الحساب' : 'تم تفعيل الحساب'); renderAdmin(); })
          .catch(function (e) { toast(e.message); });
      };
    });
    $$('[data-act="reset"]').forEach(function (btn) {
      btn.onclick = function () {
        if (!confirm('إعادة تعيين باسورد الزميل؟ هيدخل المرة الجاية ويحدد باسورد جديد.')) return;
        fn('reset', { profile_id: btn.getAttribute('data-id') })
          .then(function () { toast('تم، الزميل يحدد باسورد جديد عند الدخول'); })
          .catch(function (e) { toast(e.message); });
      };
    });
    $$('[data-act="role"]').forEach(function (btn) {
      btn.onclick = function () {
        var role = btn.getAttribute('data-role') === 'admin' ? 'member' : 'admin';
        api('/rest/v1/profiles?id=eq.' + btn.getAttribute('data-id'), { method: 'PATCH', body: { role: role }, headers: { Prefer: 'return=minimal' } })
          .then(function () { toast('تم التغيير'); renderAdmin(); })
          .catch(function (e) { toast(e.message); });
      };
    });
    $$('[data-act="reviewer"]').forEach(function (btn) {
      btn.onclick = function () {
        var uid = btn.getAttribute('data-id');
        var mine = scopes.filter(function (s) { return s.profile_id === uid; });
        openSheet('<h2>نطاق المراجعة</h2><p class="muted small">المراجع يعتمد ملاحظات العناصر في النطاق ده.</p><div id="e"></div>' +
          (mine.length ? '<div class="small" style="margin-bottom:10px">' + mine.map(function (s) {
            return '<div class="row between" style="padding:6px 0;border-bottom:1px solid #eef3f7"><span>' + scopeText(s) + '</span>' +
              '<button class="btn sm danger" data-del="' + s.id + '">إزالة</button></div>';
          }).join('') + '</div>' : '<div class="empty">مش مراجع على أي نطاق</div>') +
          '<div class="field"><label>إضافة نطاق</label><select id="sc"><option value="all">كل النظام</option>' +
          refs.sectors.map(function (s) { return '<option value="s:' + s.id + '">قطاع ' + esc(s.name) + '</option>'; }).join('') +
          refs.branches.map(function (b) { return '<option value="b:' + b.id + '">فرع ' + esc(b.name) + ' — ' + esc(b.city) + '</option>'; }).join('') +
          '</select></div><button class="btn" id="addSc">إضافة</button>', function () {
          $$('[data-del]').forEach(function (d) {
            d.onclick = function () {
              api('/rest/v1/reviewer_scopes?id=eq.' + d.getAttribute('data-del'), { method: 'DELETE' })
                .then(function () { closeSheet(); renderAdmin(); }).catch(function (e) { toast(e.message); });
            };
          });
          $('#addSc').onclick = function () {
            var v = $('#sc').value, body = { profile_id: uid, sector_id: null, branch_id: null };
            if (v.indexOf('s:') === 0) body.sector_id = v.slice(2);
            if (v.indexOf('b:') === 0) body.branch_id = v.slice(2);
            api('/rest/v1/reviewer_scopes', { method: 'POST', body: body, headers: { Prefer: 'return=minimal' } })
              .then(function () { closeSheet(); toast('تم'); renderAdmin(); })
              .catch(function (e) { $('#e').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; });
          };
        });
      };
    });
    $$('[data-done]').forEach(function (b) {
      b.onclick = function () {
        api('/rest/v1/password_reset_requests?id=eq.' + b.getAttribute('data-done'), { method: 'PATCH', body: { handled: true, handled_by: profile.id, handled_at: new Date().toISOString() }, headers: { Prefer: 'return=minimal' } })
          .then(function () { renderAdmin(); }).catch(function (e) { toast(e.message); });
      };
    });
  });
}

/* ---------- حسابي ---------- */
function renderMe() {
  screen(function () {
    return '<div class="card"><h2>حسابي</h2>' +
      '<div class="small"><div>الاسم: <b>' + esc(profile.full_name || '—') + '</b></div>' +
      '<div>رقم العامل: <b>' + esc(profile.employee_no) + '</b></div>' +
      '<div>الدور: <b>' + (profile.role === 'admin' ? 'أدمن' : 'زميل') + '</b></div></div>' +
      '<div class="sep"></div>' +
      '<button class="btn ghost" id="chpw">تغيير الباسورد</button>' +
      '<button class="btn danger" id="out" style="margin-top:8px">تسجيل خروج</button></div>';
  }, 'حسابي', true, function () {
    $('#out').onclick = logout;
    $('#chpw').onclick = function () {
      openSheet('<h2>تغيير الباسورد</h2><div id="e"></div>' +
        '<div class="field"><label>الباسورد الجديد</label><input id="p1" type="password" minlength="6"></div>' +
        '<div class="field"><label>تأكيد الباسورد</label><input id="p2" type="password" minlength="6"></div>' +
        '<button class="btn" id="sv">حفظ</button>', function () {
        $('#sv').onclick = function () {
          var p1 = $('#p1').value, p2 = $('#p2').value;
          if (p1.length < 6) return ($('#e').innerHTML = '<div class="err">الباسورد لازم ٦ حروف أو أرقام</div>');
          if (p1 !== p2) return ($('#e').innerHTML = '<div class="err">الباسوردين مش زي بعض</div>');
          fetch(CFG.url + '/auth/v1/user', {
            method: 'PUT',
            headers: { apikey: CFG.anon, Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json' },
            body: JSON.stringify({ password: p1 })
          }).then(function (r) {
            if (!r.ok) return r.json().then(function (d) { throw new Error(arHttp(d, r.status)); });
            closeSheet(); toast('تم تغيير الباسورد');
          }).catch(function (e) { $('#e').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; });
        };
      });
    };
  });
}


/* ---------- رفع الوسائط ---------- */
function uploadMedia(blob, bucket, ext) {
  var path = new Date().toISOString().slice(0, 10) + '/' + (window.crypto && crypto.randomUUID ? crypto.randomUUID() : String(Date.now())) + '.' + ext;
  return fetch(CFG.url + '/storage/v1/object/' + bucket + '/' + path, {
    method: 'POST',
    headers: { apikey: CFG.anon, Authorization: 'Bearer ' + session.access_token, 'Content-Type': blob.type || 'application/octet-stream', 'x-upsert': 'false' },
    body: blob
  }).then(function (r) {
    if (!r.ok) throw new Error('تعذر رفع الملف، جرّب تاني');
    return path;
  });
}

/* ---------- نموذج الملاحظة (نص + صورة + صوت) ---------- */
function noteSheet(item, roundId, onSaved) {
  var photoBlob = null, voiceBlob = null, voiceSec = 0, rec = null, timer = null;
  openSheet('<h2>ملاحظة جديدة</h2><p class="muted small">' + esc(item.type_name || '') + ' ' + esc(item.code) + '</p><div id="e"></div>' +
    '<div class="field"><label for="nb">الملاحظة</label><textarea id="nb" placeholder="اكتب اللي شفته…"></textarea></div>' +
    '<div class="field"><label for="np">صورة</label><input id="np" type="file" accept="image/*" capture="environment"><div id="npv" class="hint">مفيش صورة</div></div>' +
    '<div class="field"><label>تسجيل صوتي</label><button class="btn soft" id="rec" type="button">🎙️ ابدأ التسجيل</button><div id="rv" class="hint">مفيش تسجيل</div></div>' +
    '<button class="btn" id="saveNote" type="button">حفظ الملاحظة</button>', function () {
    $('#np').onchange = function () {
      var f = this.files && this.files[0];
      if (!f) return;
      $('#npv').textContent = 'جاري تجهيز الصورة…';
      compressImage(f).then(function (b) {
        photoBlob = b;
        $('#npv').innerHTML = '<img src="' + URL.createObjectURL(b) + '" style="width:100%;max-height:120px;object-fit:cover;border-radius:10px;margin-top:6px">';
      }).catch(function (e) { $('#npv').textContent = e.message; });
    };
    $('#rec').onclick = function () {
      var btn = this;
      if (rec && rec.state === 'recording') { rec.stop(); return; }
      if (!navigator.mediaDevices || !window.MediaRecorder) { $('#rv').textContent = 'التسجيل الصوتي مش مدعوم على المتصفح ده'; return; }
      navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
        var chunks = [], started = Date.now();
        rec = new MediaRecorder(stream);
        rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
        rec.onstop = function () {
          clearInterval(timer);
          stream.getTracks().forEach(function (t) { t.stop(); });
          voiceSec = Math.round((Date.now() - started) / 1000);
          voiceBlob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
          $('#rv').textContent = 'تم التسجيل (' + voiceSec + ' ث)';
          btn.textContent = '🎙️ ابدأ التسجيل';
        };
        rec.start();
        btn.textContent = '⏹️ إيقاف التسجيل';
        $('#rv').textContent = 'جاري التسجيل… 0 ث';
        timer = setInterval(function () { $('#rv').textContent = 'جاري التسجيل… ' + Math.round((Date.now() - started) / 1000) + ' ث'; }, 1000);
      }).catch(function () { $('#rv').textContent = 'محتاج إذن المايك من المتصفح'; });
    };
    $('#saveNote').onclick = function () {
      var body = $('#nb').value.trim();
      if (!body && !photoBlob && !voiceBlob) return ($('#e').innerHTML = '<div class="err">اكتب ملاحظة أو صوّر أو سجّل صوت</div>');
      var b = $('#saveNote'); b.disabled = true; b.textContent = 'جاري الحفظ…';
      var payload = { item_id: item.id, author_id: profile.id, body: body || null, round_id: roundId || null };
      Promise.all([
        photoBlob ? uploadMedia(photoBlob, 'item-photos', 'jpg') : Promise.resolve(null),
        voiceBlob ? uploadMedia(voiceBlob, 'note-audio', 'webm') : Promise.resolve(null)
      ]).then(function (r) {
        if (r[0]) payload.photo_paths = [r[0]];
        if (r[1]) { payload.voice_path = r[1]; payload.voice_seconds = voiceSec; }
        return api('/rest/v1/notes', { method: 'POST', body: payload, headers: { Prefer: 'return=minimal' } });
      }).then(function () {
        closeSheet(); toast('تم حفظ الملاحظة');
        if (onSaved) onSaved();
      }).catch(function (e) {
        $('#e').innerHTML = '<div class="err">' + esc(e.message) + '</div>';
        b.disabled = false; b.textContent = 'حفظ الملاحظة';
      });
    };
  });
}

/* ---------- نموذج المرور ---------- */
var roundState = { sector: '', branch: '', building: '', items: [], marks: {}, notes: {} };

function renderRound() {
  loading();
  loadRefs().then(function () {
    roundState.items = []; roundState.marks = {}; roundState.notes = {};
    drawRound();
  }).catch(function (e) { fail(e, renderRound); });
}

function drawRound() {
  var r = refs;
  var branchOpts = r.branches.filter(function (b) { return !roundState.sector || b.sector_id === roundState.sector; });
  var bldOpts = r.buildings.filter(function (b) { return !roundState.branch || b.branch_id === roundState.branch; });
  screen(function () {
    var rows = roundState.items.map(function (it) {
      var m = roundState.marks[it.id] || {};
      var hasNote = !!roundState.notes[it.id];
      return '<div class="tree-node"><div style="flex:1"><div class="nm">' + esc(it.type_name) + ' ' + esc(it.code) + '</div>' +
        '<div class="sub">' + esc(it.location_detail) + ' · ' + stateChip(it.inspection_state) + '</div>' +
        '<button class="linkbtn" data-note="' + it.id + '">' + (hasNote ? '✓ ملاحظة محفوظة' : '+ ملاحظة/صورة/صوت') + '</button></div>' +
        '<div style="text-align:left"><label class="small"><input type="checkbox" data-check="' + it.id + '"' + (m.checked ? ' checked' : '') + '> اتعمل</label>' +
        '<select data-res="' + it.id + '" class="small" style="margin-top:4px">' +
        '<option value="">النتيجة</option><option value="ok"' + (m.result === 'ok' ? ' selected' : '') + '>سليم</option>' +
        '<option value="maintenance"' + (m.result === 'maintenance' ? ' selected' : '') + '>يحتاج صيانة</option>' +
        '<option value="out_of_service"' + (m.result === 'out_of_service' ? ' selected' : '') + '>خارج الخدمة</option></select></div></div>';
    }).join('');
    return '<div class="card"><h2>نموذج مرور</h2>' +
      '<div class="field"><label>القطاع</label><select id="rSec"><option value="">— اختار —</option>' + r.sectors.map(function (s) { return '<option value="' + s.id + '"' + (roundState.sector === s.id ? ' selected' : '') + '>' + esc(s.name) + '</option>'; }).join('') + '</select></div>' +
      '<div class="field"><label>الفرع</label><select id="rBr"><option value="">— اختار —</option>' + branchOpts.map(function (b) { return '<option value="' + b.id + '"' + (roundState.branch === b.id ? ' selected' : '') + '>' + esc(b.name) + ' — ' + esc(b.city) + '</option>'; }).join('') + '</select></div>' +
      '<div class="field"><label>المبنى / المقر</label><select id="rBd"><option value="">— اختار —</option>' + bldOpts.map(function (b) { return '<option value="' + b.id + '"' + (roundState.building === b.id ? ' selected' : '') + '>' + esc(b.name) + '</option>'; }).join('') + '</select></div>' +
      '</div>' +
      (roundState.building ? ('<div class="card"><h2>عناصر المبنى (' + roundState.items.length + ')</h2>' + (rows || '<div class="empty">مفيش عناصر في المبنى ده</div>') + '</div>' +
        '<div class="card"><div class="field"><label>ملاحظة عامة على المرور</label><textarea id="rGen"></textarea></div>' +
        '<button class="btn" id="saveRound">حفظ المرور</button></div>') : '');
  }, 'نموذج مرور', true, function () {
    $('#rSec').onchange = function () { roundState.sector = this.value; roundState.branch = ''; roundState.building = ''; roundState.items = []; drawRound(); };
    $('#rBr').onchange = function () { roundState.branch = this.value; roundState.building = ''; roundState.items = []; drawRound(); };
    $('#rBd').onchange = function () {
      roundState.building = this.value;
      if (!roundState.building) { roundState.items = []; return drawRound(); }
      loading();
      api('/rest/v1/v_items?select=*&building_id=eq.' + roundState.building + '&active=eq.true&order=code.asc').then(function (list) {
        roundState.items = list || [];
        drawRound();
      }).catch(function (e) { toast(e.message); });
    };
    $$('[data-check]').forEach(function (c) {
      c.onchange = function () {
        var id = c.getAttribute('data-check');
        roundState.marks[id] = roundState.marks[id] || {};
        roundState.marks[id].checked = c.checked;
        if (c.checked) {
          var s = document.querySelector('[data-res="' + id + '"]');
          if (s && !s.value) { s.value = 'ok'; roundState.marks[id].result = 'ok'; }
        }
      };
    });
    $$('[data-res]').forEach(function (s) {
      s.onchange = function () {
        var id = s.getAttribute('data-res');
        roundState.marks[id] = roundState.marks[id] || {};
        roundState.marks[id].result = s.value;
      };
    });
    $$('[data-note]').forEach(function (b) {
      b.onclick = function () {
        var id = b.getAttribute('data-note');
        var it = roundState.items.filter(function (x) { return x.id === id; })[0];
        noteSheet(it, null, function () { roundState.notes[id] = true; drawRound(); });
      };
    });
    if ($('#saveRound')) $('#saveRound').onclick = saveRound;
  });
}

function saveRound() {
  var checked = Object.keys(roundState.marks).filter(function (k) { return roundState.marks[k].checked; });
  if (!checked.length && !Object.keys(roundState.notes).length) return toast('علّم عنصر واحد على الأقل');
  var btn = $('#saveRound'); btn.disabled = true; btn.textContent = 'جاري الحفظ…';
  var gen = $('#rGen') ? $('#rGen').value.trim() : '';
  api('/rest/v1/rounds?select=id', { method: 'POST', headers: { Prefer: 'return=representation' }, body: { building_id: roundState.building, user_id: profile.id, general_note: gen || null, status: 'submitted' } })
    .then(function (rows) {
      var roundId = rows[0].id;
      var rowsToAdd = checked.map(function (id) {
        return { round_id: roundId, item_id: id, checked: true, result: roundState.marks[id].result || 'ok' };
      });
      if (!rowsToAdd.length) return roundId;
      return api('/rest/v1/round_items', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: rowsToAdd }).then(function () { return roundId; });
    })
    .then(function () {
      toast('تم حفظ المرور وتسجيل الفحوصات');
      go('#/');
    })
    .catch(function (e) {
      toast(e.message);
      btn.disabled = false; btn.textContent = 'حفظ المرور';
    });
}

/* ---------- اعتماد الملاحظات ---------- */
function renderNotes() {
  loading();
  api('/rest/v1/notes?select=*,item:items(code,type_code,location_detail,building:buildings(name,branch:branches(name))),author:profiles!notes_author_id_fkey(full_name)&order=created_at.desc&limit=40')
    .then(function (list) { drawNotes(list || []); })
    .catch(function (e) { fail(e, renderNotes); });
}

function drawNotes(list) {
  screen(function () {
    var rows = list.map(function (n) {
      var it = n.item || {};
      var bld = it.building || {};
      var br = bld.branch || {};
      return '<div class="card"><div class="row between"><div><div class="nm" style="font-weight:700">' + esc(it.code || '') + ' — ' + esc(bld.name || '') + '</div>' +
        '<div class="small muted">' + esc(br.name || '') + ' · ' + fmtDate(n.created_at) + ' · ' + esc((n.author && n.author.full_name) || '') + '</div></div>' +
        '<span class="chip ' + (n.status === 'approved' ? 'ok' : 'due') + '">' + (n.status === 'approved' ? 'معتمدة' : 'مفتوحة') + '</span></div>' +
        (n.body ? '<div class="small" style="margin-top:8px">' + esc(n.body) + '</div>' : '') +
        '<div class="row small muted" style="gap:10px;margin-top:6px">' +
        (n.voice_path ? '<span>🎙️ تسجيل صوتي</span>' : '') + (n.photo_paths && n.photo_paths.length ? '<span>📷 صورة</span>' : '') + '</div>' +
        (n.status !== 'approved' ? '<button class="btn sm soft" data-ok="' + n.id + '" style="margin-top:10px">اعتماد الملاحظة</button>' : '') + '</div>';
    }).join('');
    return rows || '<div class="empty">مفيش ملاحظات</div>';
  }, 'الملاحظات', true, function () {
    $$('[data-ok]').forEach(function (b) {
      b.onclick = function () {
        b.disabled = true; b.textContent = 'جاري الاعتماد…';
        api('/rest/v1/notes?id=eq.' + b.getAttribute('data-ok'), {
          method: 'PATCH', headers: { Prefer: 'return=minimal' },
          body: { status: 'approved', approved_by: profile.id, approved_at: new Date().toISOString() }
        }).then(function () { toast('تم الاعتماد'); renderNotes(); })
          .catch(function (e) { toast(e.message); b.disabled = false; b.textContent = 'اعتماد الملاحظة'; });
      };
    });
  });
}

/* ---------- الإشعارات ---------- */
function renderNotifications() {
  loading();
  api('/rest/v1/notifications?select=*&user_id=eq.' + profile.id + '&order=created_at.desc&limit=50')
    .then(function (list) {
      var arr = list || [];
      screen(function () {
        var rows = arr.map(function (n) {
          return '<div class="tree-node"><div><div class="nm">' + esc(n.title) + '</div>' +
            '<div class="sub">' + esc(n.body || '') + ' · ' + fmtDate(n.created_at) + '</div></div>' +
            (n.read_at ? '' : '<span class="tag">جديد</span>') + '</div>';
        }).join('');
        return '<div class="card">' + (rows || '<div class="empty">مفيش إشعارات</div>') + '</div>' +
          (arr.length ? '<button class="btn ghost" id="markAll">علّم الكل مقروء</button>' : '');
      }, 'الإشعارات', true, function () {
        if ($('#markAll')) $('#markAll').onclick = function () {
          api('/rest/v1/notifications?user_id=eq.' + profile.id + '&read_at=is.null', {
            method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: { read_at: new Date().toISOString() }
          }).then(function () { toast('تم'); renderNotifications(); }).catch(function (e) { toast(e.message); });
        };
      });
    }).catch(function (e) { fail(e, renderNotifications); });
}

/* ---------- القائمة ---------- */
function openMenu() {
  openSheet('<h2>' + esc((profile && profile.full_name) || 'حسابي') + '</h2>' +
    '<div class="small muted" style="margin-bottom:10px">رقم العامل: ' + esc(profile ? profile.employee_no : '') + '</div>' +
    '<button class="btn soft" id="mRound">نموذج مرور</button>' +
    '<button class="btn soft" id="mNotes">الملاحظات</button>' +
    '<button class="btn soft" id="mNotif">الإشعارات</button>' +
    '<button class="btn soft" id="mMe">حسابي</button>' +
    (profile && profile.role === 'admin' ? '<button class="btn soft" id="mAdmin">الإدارة</button>' : '') +
    '<button class="btn danger" id="mOut">تسجيل خروج</button>', function () {
    $('#mRound').onclick = function () { closeSheet(); go('#/round'); };
    $('#mNotes').onclick = function () { closeSheet(); go('#/notes'); };
    $('#mNotif').onclick = function () { closeSheet(); go('#/notifications'); };
    $('#mMe').onclick = function () { closeSheet(); go('#/me'); };
    if ($('#mAdmin')) $('#mAdmin').onclick = function () { closeSheet(); go('#/admin'); };
    $('#mOut').onclick = function () { closeSheet(); logout(); };
  });
}

/* ---------- التوجيه ---------- */
function render() {
  var h = location.hash || '#/';
  if (!session) {
    if (h === '#/setup') return renderSetup();
    if (h === '#/first') return renderFirst();
    if (h === '#/forgot') return renderForgot();
    return renderLogin();
  }
  if (h === '#/first') return renderFirst();
  if (h === '#/itemnew') return renderItemForm(null);
  if (/^#\/item\/[^/]+\/edit$/.test(h)) return renderItemForm(h.split('/')[2]);
  if (/^#\/item\/[^/]+$/.test(h)) return renderItem(h.split('/')[2]);
  if (h === '#/items') return renderItems();
  if (h === '#/round') return renderRound();
  if (h === '#/notes') return renderNotes();
  if (h === '#/notifications') return renderNotifications();
  if (h === '#/structure') return renderStructure();
  if (h === '#/admin') return renderAdmin();
  if (h === '#/me') return renderMe();
  return renderHome();
}

/* ---------- البدء ---------- */
function boot() {
  $('#btnMenu').onclick = openMenu;
  $('#btnBack').onclick = function () { history.back(); };
  loadSession();
  if (session && session.access_token) {
    loadProfile().then(function () {
      route();
    }).catch(function () {
      clearSession();
      checkSystem();
    });
  } else {
    checkSystem();
  }
}

function checkSystem() {
  fn('status').then(function (d) {
    if (!d.ready) go('#/setup'); else go('#/login');
  }).catch(function () {
    go('#/login');
  });
}

boot();
})();
