/* free-ai Admin — WebAuthn Passkey console + VIP invite links */
(function () {
  "use strict";

  function $(id) { return document.getElementById(id); }

  /* ---------------- base64url helpers ---------------- */
  function bufToB64u(buf) {
    var b = new Uint8Array(buf);
    var s = "";
    for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }
  function b64uToBuf(s) {
    s = String(s || "").replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    var bin = atob(s);
    var u = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u.buffer;
  }

  /* ---------------- fetch wrapper ---------------- */
  function api(path, opts) {
    var o = Object.assign({ credentials: "same-origin", headers: {} }, opts || {});
    if (o.body !== undefined && o.body !== null && typeof o.body !== "string") {
      o.body = JSON.stringify(o.body);
      o.headers["Content-Type"] = "application/json";
    }
    return fetch(path, o).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        return { status: res.status, ok: res.ok && data && data.ok !== false, data: data || {} };
      });
    });
  }

  /* ---------------- ui helpers ---------------- */
  function msg(id, text, kind) {
    var el = $(id);
    if (!el) return;
    el.textContent = text || "";
    el.hidden = !text;
    el.className = "a-msg" + (kind ? " " + kind : "");
  }
  var toastTimer = null;
  function toast(text) {
    var el = $("toast");
    if (!el) return;
    el.textContent = text;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 2400);
  }
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(String(text)).then(function () { return true; }).catch(function () { return fallbackCopy(text); });
    }
    return Promise.resolve(fallbackCopy(text));
  }
  function fallbackCopy(text) {
    try {
      var ta = document.createElement("textarea");
      ta.value = String(text);
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, ta.value.length);
      var ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch (_) { return false; }
  }
  function fmtDate(iso) {
    if (!iso) return "—";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "—";
    try {
      return d.toLocaleDateString("ko-KR", { month: "short", day: "numeric" }) + " " +
        d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
    } catch (_) { return d.toISOString().slice(0, 16).replace("T", " "); }
  }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function errorText(code) {
    var map = {
      invalid_setup_token: "설정 토큰이 올바르지 않아요. 토큰을 다시 확인해 주세요.",
      setup_closed: "초기 등록은 이미 완료됐어요. 패스키로 로그인해 주세요.",
      setup_not_configured: "설정 토큰 시크릿이 아직 등록되지 않았어요.",
      admin_not_configured: "관리자 설정(시크릿)이 아직 완료되지 않았어요.",
      unauthorized: "로그인이 필요해요. 다시 로그인해 주세요.",
      last_passkey: "마지막 하나 남은 패스키는 지울 수 없어요.",
      rate_limited: "시도가 너무 많아요. 잠시 후 다시 해 보세요.",
      challenge_invalid: "인증 시간이 만료됐어요. 다시 시도해 주세요.",
      invalid_signature: "서명 확인에 실패했어요. 다시 시도해 주세요.",
      origin_mismatch: "허용된 주소가 아니에요.",
      credential_exists: "이미 등록된 패스키예요.",
      invalid_credential: "패스키 정보가 올바르지 않아요. 다시 시도해 주세요.",
      invalid_attestation: "이 기기의 패스키 등록 정보를 읽지 못했어요.",
      user_verification_required: "Face ID / Touch ID 확인이 필요해요.",
      invalid_expires: "만료 기간 값이 올바르지 않아요.",
      kv_not_bound: "저장소(KV)가 연결되지 않았어요."
    };
    return map[code] || ("오류: " + (code || "알 수 없음"));
  }
  function webauthnError(err) {
    if (!err) return "인증에 실패했어요.";
    var n = err.name || "";
    if (n === "NotAllowedError" || n === "AbortError") return "인증이 취소됐거나 시간이 초과됐어요. 다시 시도해 주세요.";
    if (n === "InvalidStateError") return "이 기기에는 이미 등록된 패스키가 있어요.";
    if (n === "SecurityError") return "HTTPS(보안 연결)에서만 패스키를 쓸 수 있어요.";
    if (n === "NotSupportedError") return "이 브라우저는 패스키를 지원하지 않아요.";
    return "패스키 오류: " + (err.message || n || "알 수 없음");
  }
  function webauthnSupported() {
    return !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.get && navigator.credentials.create);
  }

  /* ---------------- state ---------------- */
  var me = null;
  var busy = false;

  function showAuth() {
    $("authView").hidden = false;
    $("dashView").hidden = true;
  }
  function showDash() {
    $("authView").hidden = true;
    $("dashView").hidden = false;
    loadAll();
  }

  /* ---------------- login ---------------- */
  function doLogin() {
    if (busy) return;
    if (!webauthnSupported()) {
      msg("loginMsg", "이 브라우저에서는 패스키를 쓸 수 없어요. iPhone Safari 최신 버전이나 Chrome에서 열어 주세요.", "err");
      return;
    }
    busy = true;
    var btn = $("loginBtn");
    btn.disabled = true;
    msg("loginMsg", "Face ID / Touch ID 확인 중…", "info");
    api("/api/admin/login/options", { method: "POST", body: {} })
      .then(function (optRes) {
        if (!optRes.ok) { throw { _app: true, code: optRes.data && optRes.data.error }; }
        var o = optRes.data;
        if (o.hasPasskeys === false) {
          throw { _app: true, text: "아직 등록된 패스키가 없어요. 아래 '최초 1회 기기 등록'을 먼저 해 주세요.", openSetup: true };
        }
        var pk = {
          challenge: b64uToBuf(o.challenge),
          rpId: o.rpId,
          timeout: o.timeout || 300000,
          userVerification: o.userVerification || "required"
        };
        if (o.allowCredentials && o.allowCredentials.length) {
          pk.allowCredentials = o.allowCredentials.map(function (c) {
            return { type: "public-key", id: b64uToBuf(c.id) };
          });
        }
        return navigator.credentials.get({ publicKey: pk });
      })
      .then(function (cred) {
        if (!cred) throw { _app: true, text: "패스키가 선택되지 않았어요." };
        var r = cred.response;
        return api("/api/admin/login/verify", {
          method: "POST",
          body: {
            id: cred.id,
            clientDataJSON: bufToB64u(r.clientDataJSON),
            authenticatorData: bufToB64u(r.authenticatorData),
            signature: bufToB64u(r.signature),
            userHandle: r.userHandle ? bufToB64u(r.userHandle) : undefined
          }
        }).then(function (v) {
          if (!v.ok) throw { _app: true, code: v.data && v.data.error };
          return v;
        });
      })
      .then(function (v) {
        me = v.data;
        msg("loginMsg", "");
        toast("Face ID / 패스키 로그인 완료 ✓");
        showDash();
      })
      .catch(function (err) {
        if (err && err._app) {
          msg("loginMsg", err.text || errorText(err.code), "err");
          if (err.openSetup) $("setupDetails").open = true;
        } else {
          msg("loginMsg", webauthnError(err), "err");
        }
      })
      .then(function () {
        busy = false;
        btn.disabled = false;
      });
  }

  /* ---------------- register (first-time setup OR add device) ---------------- */
  function doRegister(mode) {
    if (busy) return;
    var isSetup = mode === "setup";
    var msgId = isSetup ? "setupMsg" : "addKeyMsg";
    var btn = isSetup ? $("setupBtn") : $("addKeyBtn");
    var labelInput = isSetup ? $("setupLabel") : $("addKeyLabel");
    var label = (labelInput.value || "").trim();
    var setupToken = isSetup ? ($("setupToken").value || "").trim() : "";
    if (isSetup && !setupToken) {
      msg(msgId, "일회용 설정 토큰을 입력해 주세요.", "err");
      $("setupToken").focus();
      return;
    }
    if (!webauthnSupported()) {
      msg(msgId, "이 브라우저에서는 패스키를 쓸 수 없어요. iPhone Safari 최신 버전이나 Chrome에서 열어 주세요.", "err");
      return;
    }
    busy = true;
    btn.disabled = true;
    msg(msgId, "이 기기에 패스키를 만드는 중…", "info");
    var reqBody = { label: label };
    if (isSetup) reqBody.setupToken = setupToken;
    api("/api/admin/register/options", { method: "POST", body: reqBody })
      .then(function (optRes) {
        if (!optRes.ok) throw { _app: true, code: optRes.data && optRes.data.error };
        var o = optRes.data;
        var pk = {
          challenge: b64uToBuf(o.challenge),
          rp: o.rp,
          user: { id: b64uToBuf(o.user.id), name: o.user.name, displayName: o.user.displayName },
          pubKeyCredParams: o.pubKeyCredParams,
          timeout: o.timeout || 300000,
          attestation: o.attestation || "none",
          authenticatorSelection: o.authenticatorSelection || { residentKey: "preferred", userVerification: "required" }
        };
        if (o.excludeCredentials && o.excludeCredentials.length) {
          pk.excludeCredentials = o.excludeCredentials.map(function (c) {
            return { type: "public-key", id: b64uToBuf(c.id) };
          });
        }
        return navigator.credentials.create({ publicKey: pk });
      })
      .then(function (cred) {
        if (!cred) throw { _app: true, text: "패스키가 만들어지지 않았어요." };
        var r = cred.response;
        var body = {
          credential: {
            id: cred.id,
            rawId: bufToB64u(cred.rawId),
            clientDataJSON: bufToB64u(r.clientDataJSON),
            attestationObject: bufToB64u(r.attestationObject)
          },
          label: label
        };
        if (isSetup) body.setupToken = setupToken;
        return api("/api/admin/register/verify", { method: "POST", body: body }).then(function (v) {
          if (!v.ok) throw { _app: true, code: v.data && v.data.error };
          return v;
        });
      })
      .then(function (v) {
        msg(msgId, "");
        if (isSetup) {
          $("setupToken").value = "";
          $("setupDetails").hidden = true;
          $("setupClosedNote").hidden = false;
          me = v.data;
          toast("관리자 패스키 등록 완료 ✓");
          showDash();
        } else {
          labelInput.value = "";
          toast("새 패스키가 추가됐어요 ✓");
          loadAll();
        }
      })
      .catch(function (err) {
        if (err && err._app) msg(msgId, err.text || errorText(err.code), "err");
        else msg(msgId, webauthnError(err), "err");
      })
      .then(function () {
        busy = false;
        btn.disabled = false;
      });
  }

  /* ---------------- dashboard data ---------------- */
  function loadAll() {
    return api("/api/admin/overview").then(function (res) {
      if (res.status === 401) {
        me = null;
        showAuth();
        msg("loginMsg", "로그인이 만료됐어요. 다시 로그인해 주세요.", "info");
        return;
      }
      if (!res.ok) {
        toast(errorText(res.data && res.data.error));
        return;
      }
      var d = res.data;
      var s = d.stats || {};
      $("statActive").textContent = s.activeVip || 0;
      $("statPasskeys").textContent = s.passkeys || 0;
      $("statTotal").textContent = s.totalVip || 0;
      $("whoami").textContent = "패스키 " + (s.passkeys || 0) + "개 · 현재 기기: " + ((me && (me.label || me.credId)) ? (me.label || "관리자") : "관리자");
      renderInvites(d.invites || []);
      renderPasskeys(d.passkeys || []);
    }).catch(function () {
      toast("목록을 불러오지 못했어요.");
    });
  }

  function renderInvites(list) {
    var box = $("inviteList");
    box.textContent = "";
    if (!list.length) {
      box.appendChild(el("div", "a-empty", "아직 만든 VIP 링크가 없어요. 위에서 첫 링크를 만들어 보세요."));
      return;
    }
    list.forEach(function (inv) {
      var item = el("div", "a-item" + (inv.status === "active" ? "" : " is-off"));
      var main = el("div", "a-item-main");
      var title = el("div", "a-item-title");
      title.appendChild(el("span", "a-label-txt", inv.label || "VIP"));
      var stText = inv.status === "active" ? "활성" : inv.status === "revoked" ? "회수됨" : "만료";
      title.appendChild(el("span", "a-pill " + inv.status, stText));
      title.appendChild(el("span", "a-pill count", "기기 " + inv.claimed + "/" + inv.maxDevices));
      main.appendChild(title);
      var metaBits = [];
      metaBits.push(inv.lastUsedAt ? "마지막 사용 " + fmtDate(inv.lastUsedAt) : "사용 전");
      metaBits.push(inv.expiresAt ? "만료 " + fmtDate(inv.expiresAt) : "무제한");
      metaBits.push("생성 " + fmtDate(inv.createdAt));
      main.appendChild(el("div", "a-item-meta", metaBits.join(" · ")));
      item.appendChild(main);

      var actions = el("div", "a-item-actions");
      var copyBtn = el("button", "a-btn a-btn-secondary a-btn-sm", "링크 복사");
      copyBtn.type = "button";
      copyBtn.addEventListener("click", function () {
        copyText(inv.url).then(function (ok) {
          toast(ok ? "VIP 링크 복사됨 ✓" : "복사 실패 — 길게 눌러 복사해 주세요.");
        });
      });
      actions.appendChild(copyBtn);
      if (inv.status === "active") {
        var revBtn = el("button", "a-btn a-btn-danger a-btn-sm", "회수");
        revBtn.type = "button";
        revBtn.addEventListener("click", function () {
          revBtn.disabled = true;
          api("/api/admin/invites/revoke", { method: "POST", body: { token: inv.token } }).then(function (r) {
            if (r.ok) { toast("VIP 링크를 회수했어요"); loadAll(); }
            else { revBtn.disabled = false; toast(errorText(r.data && r.data.error)); }
          }).catch(function () { revBtn.disabled = false; toast("회수에 실패했어요."); });
        });
        actions.appendChild(revBtn);
      }
      item.appendChild(actions);
      box.appendChild(item);
    });
  }

  function renderPasskeys(list) {
    var box = $("passkeyList");
    box.textContent = "";
    list.forEach(function (pk) {
      var item = el("div", "a-item");
      var main = el("div", "a-item-main");
      var title = el("div", "a-item-title");
      title.appendChild(el("span", "", "🔑"));
      title.appendChild(el("span", "a-label-txt", pk.label || "관리자 기기"));
      if (pk.current) title.appendChild(el("span", "a-pill current", "현재 기기"));
      main.appendChild(title);
      var meta = "등록 " + fmtDate(pk.createdAt) + " · " + (pk.lastUsedAt ? "마지막 로그인 " + fmtDate(pk.lastUsedAt) : "로그인 기록 없음");
      main.appendChild(el("div", "a-item-meta", meta));
      item.appendChild(main);

      var actions = el("div", "a-item-actions");
      var del = el("button", "a-btn a-btn-danger a-btn-sm", "삭제");
      del.type = "button";
      if (list.length <= 1) {
        del.disabled = true;
        del.title = "마지막 남은 패스키는 지울 수 없어요";
      }
      del.addEventListener("click", function () {
        del.disabled = true;
        api("/api/admin/passkeys/delete", { method: "POST", body: { id: pk.id } }).then(function (r) {
          if (r.ok) {
            toast("패스키를 삭제했어요");
            if (pk.current) { me = null; showAuth(); }
            else loadAll();
          } else {
            del.disabled = false;
            toast(errorText(r.data && r.data.error));
          }
        }).catch(function () { del.disabled = false; toast("삭제에 실패했어요."); });
      });
      actions.appendChild(del);
      item.appendChild(actions);
      box.appendChild(item);
    });
  }

  /* ---------------- events ---------------- */
  function bind() {
    $("loginBtn").addEventListener("click", doLogin);
    $("setupBtn").addEventListener("click", function () { doRegister("setup"); });
    $("addKeyBtn").addEventListener("click", function (ev) { ev.preventDefault(); doRegister("add"); });
    $("addKeyForm").addEventListener("submit", function (ev) { ev.preventDefault(); doRegister("add"); });

    $("inviteForm").addEventListener("submit", function (ev) {
      ev.preventDefault();
      var btn = $("invCreate");
      var label = ($("invLabel").value || "").trim();
      var expiresIn = $("invExpires").value;
      var maxDevices = parseInt($("invDevices").value, 10) || 1;
      btn.disabled = true;
      msg("invMsg", "");
      api("/api/admin/invites", { method: "POST", body: { label: label, expiresIn: expiresIn, maxDevices: maxDevices } })
        .then(function (res) {
          if (!res.ok) { msg("invMsg", errorText(res.data && res.data.error), "err"); return; }
          var url = res.data.invite.url;
          $("invUrl").value = url;
          $("invResult").hidden = false;
          $("invLabel").value = "";
          return copyText(url).then(function (ok) {
            msg("invResultMsg", ok ? "복사됨 ✓ 친구에게 그대로 보내면 끝!" : "복사엔 실패했어요. 링크를 길게 눌러 복사해 주세요.", ok ? "ok" : "err");
            toast("VIP 링크 생성 & 복사 ✓");
            loadAll();
          });
        })
        .catch(function () { msg("invMsg", "링크를 만들지 못했어요. 잠시 후 다시 시도해 주세요.", "err"); })
        .then(function () { btn.disabled = false; });
    });

    $("invCopy").addEventListener("click", function () {
      copyText($("invUrl").value).then(function (ok) {
        msg("invResultMsg", ok ? "복사됨 ✓" : "복사엔 실패했어요. 길게 눌러 복사해 주세요.", ok ? "ok" : "err");
        if (ok) toast("복사됨 ✓");
      });
    });
    $("invRefresh").addEventListener("click", function () { loadAll(); });
    $("logoutBtn").addEventListener("click", function () {
      api("/api/admin/logout", { method: "POST" }).then(function () {
        me = null;
        showAuth();
        toast("로그아웃했어요");
      }).catch(function () { showAuth(); });
    });
  }

  /* ---------------- boot ---------------- */
  function boot() {
    bind();
    if (!webauthnSupported()) {
      msg("loginMsg", "이 브라우저에서는 패스키를 쓸 수 없어요. iPhone Safari 최신 버전이나 Chrome에서 열어 주세요.", "err");
    }
    api("/api/admin/setup/status").then(function (st) {
      var d = (st && st.data) || {};
      var open = !!d.setupOpen;
      $("setupDetails").hidden = !open;
      $("setupClosedNote").hidden = open;
      if (d.authenticated) {
        me = { admin: true, label: d.adminLabel || "", credId: d.credId || "" };
        showDash();
      } else {
        showAuth();
      }
    }).catch(function () { showAuth(); });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
