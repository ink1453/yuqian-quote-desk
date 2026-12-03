function captureInviteFragment() {
  const hash = window.location.hash;
  if (!hash || !hash.startsWith("#")) return "";

  const params = new URLSearchParams(hash.slice(1));
  const token = (params.get("invite") || "").trim();
  if (!token) return "";

  params.delete("invite");
  const remaining = params.toString();
  const cleanUrl = `${window.location.pathname}${window.location.search}${remaining ? `#${remaining}` : ""}`;
  window.history.replaceState(window.history.state, "", cleanUrl);
  return token;
}

function requiredElement(id) {
  const element = document.getElementById(id);
  if (!element) throw new Error(`缺少邀请界面节点：${id}`);
  return element;
}

function setMessage(element, text, tone = "") {
  element.textContent = text;
  element.hidden = !text;
  element.dataset.tone = tone;
}

function errorText(error) {
  return error?.message || "暂时无法完成操作，请重试。";
}

function statusLabel(status) {
  const labels = {
    pending: "待领取",
    claimed: "已登录",
    revoked: "已撤销",
    expired: "已失效",
  };
  return labels[status] || status || "已失效";
}

function normalizeInviteLevel(level) {
  if (level === "owner") return "owner";
  return level === "quote" ? "quote" : "entry";
}

function inviteLevelLabel(level) {
  if (level === "owner") return "管理员";
  return normalizeInviteLevel(level) === "quote" ? "报价员" : "录入员";
}

function colleagueRoleLabel(role) {
  if (role === "owner") return "管理员";
  if (role === "assistant") return "录入员";
  if (role === "quoter") return "报价员";
  return "";
}

function formatExpiry(expiresAt) {
  if (!expiresAt) return "长期有效";
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return "有效期未知";

  return `有效期至 ${new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date)}（北京时间）`;
}

function parseInviteToken(value) {
  const input = value.trim();
  if (!input) throw new Error("请粘贴一次性邀请链接。");

  if (/^(https?:)?\/\//i.test(input) || input.startsWith("/")) {
    let url;
    try {
      url = new URL(input, window.location.href);
    } catch {
      throw new Error("邀请链接格式不正确。");
    }
    if (url.origin !== window.location.origin) throw new Error("请使用报价台同源的一次性邀请链接。");

    const params = new URLSearchParams(url.hash.slice(1));
    const token = (params.get("invite") || "").trim();
    if (!token) throw new Error("链接中没有可领取的邀请。");
    return token;
  }

  const hash = input.startsWith("#") ? input.slice(1) : input;
  if (hash.startsWith("invite=")) return new URLSearchParams(hash).get("invite")?.trim() || "";

  return input;
}

function invitationLink(token) {
  return `${window.location.origin}/functions/v1/desk/#invite=${encodeURIComponent(token)}`;
}

export function setupAccess({ api, onSessionChange } = {}) {
  if (typeof api !== "function") throw new TypeError("setupAccess 需要 main 提供的 api 函数");

  const capturedInviteToken = captureInviteFragment();
  const ui = {
    openInvite: requiredElement("open-invite"),
    logout: requiredElement("session-logout"),
    toast: requiredElement("access-toast"),
    inviteToken: requiredElement("invite-token-input"),
    inviteEntryForm: requiredElement("invite-entry-form"),
    inviteEntryError: requiredElement("invite-entry-error"),
    inviteEntrySubmit: requiredElement("invite-entry-submit"),
    inviteDialog: requiredElement("invite-dialog"),
    openInviteDialog: requiredElement("open-invite"),
    closeInviteDialog: requiredElement("close-invite"),
    inviteForm: requiredElement("invite-form"),
    inviteLabel: requiredElement("invite-label"),
    inviteLevel: requiredElement("invite-level"),
    inviteFormError: requiredElement("invite-form-error"),
    inviteFormSubmit: requiredElement("invite-form-submit"),
    inviteResult: requiredElement("invite-result"),
    inviteLink: requiredElement("invite-link"),
    copyInvite: requiredElement("copy-invite"),
    copyMessage: requiredElement("copy-message"),
    inviteList: requiredElement("invite-list"),
    inviteListMessage: requiredElement("invite-list-message"),
    refreshInvites: requiredElement("refresh-invites"),
  };
  if (capturedInviteToken) ui.inviteToken.value = capturedInviteToken;

  let role = null;
  let generatedLink = "";
  let toastTimer = 0;
  let listVersion = 0;

  function toast(text, tone = "success") {
    window.clearTimeout(toastTimer);
    ui.toast.textContent = text;
    ui.toast.dataset.tone = tone;
    ui.toast.hidden = false;
    toastTimer = window.setTimeout(() => {
      ui.toast.hidden = true;
    }, 5000);
  }

  function resetGeneratedLink() {
    generatedLink = "";
    ui.inviteResult.hidden = true;
    ui.inviteLink.value = "";
    setMessage(ui.copyMessage, "");
  }

  function showRole(nextRole) {
    role = ["owner", "assistant", "quoter"].includes(nextRole) ? nextRole : null;
    const colleagueLabel = colleagueRoleLabel(role);
    ui.openInvite.hidden = role !== "owner";
    ui.logout.hidden = !colleagueLabel;
    ui.logout.textContent = colleagueLabel ? `退出${colleagueLabel}登录` : "退出同事登录";

    if (role !== "owner" && ui.inviteDialog.open) {
      ui.inviteDialog.close();
      resetGeneratedLink();
    }
    return role;
  }

  async function notifySessionChange() {
    if (typeof onSessionChange !== "function") return;
    try {
      await onSessionChange();
    } catch (error) {
      toast(errorText(error), "problem");
    }
  }

  async function redeemInvite(event) {
    event.preventDefault();
    setMessage(ui.inviteEntryError, "");

    let token;
    try {
      token = parseInviteToken(ui.inviteToken.value);
      if (!token) throw new Error("链接中没有可领取的邀请。");
    } catch (error) {
      setMessage(ui.inviteEntryError, errorText(error), "problem");
      return;
    }

    ui.inviteEntrySubmit.disabled = true;
    ui.inviteEntrySubmit.textContent = "正在领取…";
    try {
      const data = await api("assistant-session", "POST", { token });
      const sessionRole = data?.role;
      if (!["owner", "assistant", "quoter"].includes(sessionRole)) throw new Error("未能确认同事登录。");
      ui.inviteToken.value = "";
      generatedLink = "";
      showRole(sessionRole);
      toast(`已作为${colleagueRoleLabel(sessionRole)}进入工作台。`);
      await notifySessionChange();
    } catch (error) {
      setMessage(ui.inviteEntryError, errorText(error), "problem");
    } finally {
      ui.inviteEntrySubmit.disabled = false;
      ui.inviteEntrySubmit.textContent = "确认领取";
    }
  }

  async function logout(event) {
    event.preventDefault();
    if (!["owner", "assistant", "quoter"].includes(role)) return;

    const previousRole = role;
    ui.logout.disabled = true;
    ui.logout.textContent = "正在退出…";
    try {
      const data = await api("assistant-session/logout", "POST", {});
      if (data?.ok !== true) throw new Error("退出失败，请重试。");
      showRole(null);
      toast("已退出同事登录。");
      await notifySessionChange();
    } catch (error) {
      toast(errorText(error), "problem");
    } finally {
      ui.logout.disabled = false;
      ui.logout.textContent = `退出${colleagueRoleLabel(previousRole)}登录`;
    }
  }

  async function loadInvitations() {
    if (role !== "owner") return;
    const requestVersion = ++listVersion;
    ui.inviteList.replaceChildren();
    setMessage(ui.inviteListMessage, "正在读取邀请记录…");
    ui.refreshInvites.disabled = true;

    try {
      const data = await api("assistant-access");
      if (requestVersion !== listVersion || role !== "owner") return;
      renderInvitations(Array.isArray(data?.invitations) ? data.invitations : []);
      setMessage(ui.inviteListMessage, "");
    } catch (error) {
      if (requestVersion !== listVersion) return;
      setMessage(ui.inviteListMessage, errorText(error), "problem");
    } finally {
      if (requestVersion === listVersion) ui.refreshInvites.disabled = false;
    }
  }

  function renderInvitations(invitations) {
    ui.inviteList.replaceChildren();
    if (!invitations.length) {
      setMessage(ui.inviteListMessage, "还没有邀请记录。");
      return;
    }

    for (const invitation of invitations) {
      const status = statusLabel(invitation.status);
      const level = normalizeInviteLevel(invitation.level);
      const row = document.createElement("article");
      row.className = "invite-row";

      const summary = document.createElement("div");
      summary.className = "invite-summary";

      const name = document.createElement("h4");
      name.textContent = invitation.label || "未命名同事";

      const badges = document.createElement("div");
      badges.className = "invite-badges";

      const levelBadge = document.createElement("span");
      levelBadge.className = "invite-level";
      levelBadge.dataset.level = level;
      levelBadge.textContent = inviteLevelLabel(level);

      const badge = document.createElement("span");
      badge.className = "invite-status";
      badge.dataset.status = status;
      badge.textContent = status;
      badges.append(levelBadge, badge);

      const expiry = document.createElement("p");
      expiry.className = "invite-meta";
      expiry.textContent = formatExpiry(invitation.expiresAt);
      if (invitation.expiresAt) expiry.title = invitation.expiresAt;

      const actions = document.createElement("div");
      actions.className = "invite-actions";
      if (status === "待领取" || status === "已登录") {
        const revoke = document.createElement("button");
        revoke.type = "button";
        revoke.className = "button secondary revoke-invite";
        revoke.textContent = status === "已登录" ? "撤销设备" : "撤销链接";
        revoke.addEventListener("click", () => revokeInvitation(invitation, status));
        actions.append(revoke);
      }

      summary.append(name, badges, expiry);
      row.append(summary, actions);
      ui.inviteList.append(row);
    }
  }

  async function revokeInvitation(invitation, status) {
    const target = status === "已登录" ? "这台已登录设备" : "这条邀请链接";
    if (!window.confirm(`撤销${target}后将立即失效，确定继续吗？`)) return;

    setMessage(ui.inviteListMessage, "");
    try {
      const data = await api(`assistant-access/${encodeURIComponent(invitation.id)}/revoke`, "POST", {});
      if (String(data?.id) !== String(invitation.id)) throw new Error("撤销结果未能确认。");
      toast(status === "已登录" ? "设备已撤销。" : "邀请链接已撤销。");
      await loadInvitations();
    } catch (error) {
      setMessage(ui.inviteListMessage, errorText(error), "problem");
    }
  }

  async function createInvitation(event) {
    event.preventDefault();
    setMessage(ui.inviteFormError, "");
    resetGeneratedLink();

    const label = ui.inviteLabel.value.trim();
    const level = normalizeInviteLevel(ui.inviteLevel.value);
    if (!label) {
      setMessage(ui.inviteFormError, "请填写同事称呼。", "problem");
      ui.inviteLabel.focus();
      return;
    }

    ui.inviteFormSubmit.disabled = true;
    ui.inviteFormSubmit.textContent = "正在生成…";
    try {
      const data = await api("assistant-access", "POST", { label, level });
      if (!data?.token) throw new Error("没有生成可复制的一次性链接。");

      generatedLink = invitationLink(data.token);
      ui.inviteLink.value = generatedLink;
      ui.inviteResult.hidden = false;
      ui.inviteLabel.value = "";
      ui.inviteLevel.value = "entry";
      await copyGeneratedLink();
      await loadInvitations();
      ui.inviteLink.focus();
      ui.inviteLink.select();
    } catch (error) {
      setMessage(ui.inviteFormError, errorText(error), "problem");
    } finally {
      ui.inviteFormSubmit.disabled = false;
      ui.inviteFormSubmit.textContent = "生成一次性链接";
    }
  }

  async function copyGeneratedLink(showFailure = true) {
    if (!generatedLink) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(generatedLink);
      setMessage(ui.copyMessage, "链接已复制。", "success");
      return true;
    } catch {
      if (showFailure) {
        ui.inviteLink.focus();
        ui.inviteLink.select();
        setMessage(ui.copyMessage, "自动复制失败，请长按下方链接后复制。", "problem");
      }
      return false;
    }
  }

  function openInvitationDialog() {
    if (role !== "owner") return;
    resetGeneratedLink();
    setMessage(ui.inviteFormError, "");
    ui.inviteLevel.value = "entry";
    ui.inviteDialog.showModal();
    ui.inviteLabel.focus();
    void loadInvitations();
  }

  function closeInvitationDialog() {
    ui.inviteDialog.close();
    resetGeneratedLink();
    setMessage(ui.inviteFormError, "");
    setMessage(ui.inviteListMessage, "");
  }

  ui.inviteEntryForm.addEventListener("submit", redeemInvite);
  ui.logout.addEventListener("click", logout);
  ui.openInviteDialog.addEventListener("click", openInvitationDialog);
  ui.closeInviteDialog.addEventListener("click", closeInvitationDialog);
  ui.inviteDialog.addEventListener("close", () => {
    resetGeneratedLink();
    ui.inviteFormError.hidden = true;
    ui.inviteListMessage.hidden = true;
  });
  ui.inviteForm.addEventListener("submit", createInvitation);
  ui.copyInvite.addEventListener("click", () => void copyGeneratedLink(true));
  ui.refreshInvites.addEventListener("click", () => void loadInvitations());

  showRole(null);
  return { showRole };
}
