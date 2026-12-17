'use strict'
// Client dashboard. Plain JS, no inline scripts (the page's CSP allows only this file).
;(() => {
  const $ = (sel) => document.querySelector(sel)
  const show = (el, on) => el.classList.toggle('hidden', !on)

  async function api(path, opts = {}) {
    const res = await fetch('/api/' + path, {
      method: opts.method || 'GET',
      headers: opts.body ? { 'content-type': 'application/json' } : {},
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin'
    })
    let data = {}
    try {
      data = await res.json()
    } catch {
      data = {}
    }
    if (!res.ok) {
      const err = new Error(data.error || 'Something went wrong (' + res.status + ')')
      err.status = res.status
      throw err
    }
    return data
  }

  const fmtDate = (iso) => {
    try {
      return new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
    } catch {
      return iso
    }
  }
  const fmtSlot = (slot) => {
    if (!slot) return ''
    const [d, t] = slot.split(' ')
    const date = new Date(d + 'T00:00:00+05:30')
    const day = date.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' })
    return 'Posts ' + day + ', ' + t + ' IST'
  }

  let user = null

  // ---------- views ----------
  function showLogin() {
    user = null
    show($('#login-view'), true)
    show($('#app-view'), false)
    show($('#logout'), false)
    $('#who').textContent = ''
    $('#brand').textContent = 'Content dashboard'
  }

  function showApp() {
    show($('#login-view'), false)
    show($('#app-view'), true)
    show($('#logout'), true)
    $('#who').textContent = user.name
    $('#brand').textContent = user.clientName || 'Content dashboard'
    loadDrafts()
  }

  function selectTab(name) {
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === name))
    for (const t of ['approve', 'brief', 'history', 'account']) show($('#tab-' + t), t === name)
    if (name === 'approve') loadDrafts()
    if (name === 'brief') loadBriefs()
    if (name === 'history') loadHistory()
  }

  function handleAuthError(err) {
    if (err && err.status === 401) {
      showLogin()
      return true
    }
    return false
  }

  // ---------- drafts ----------
  function renderDraft(d, decidable) {
    const node = $('#draft-tpl').content.firstElementChild.cloneNode(true)
    const kind = node.querySelector('.kind')
    kind.textContent = d.kind === 'video' ? 'Video' : 'Script'
    node.querySelector('.title').textContent = d.title
    node.querySelector('.slot').textContent = fmtSlot(d.slot)
    if (d.kind === 'video' && d.videoUrl && /^https:\/\//.test(d.videoUrl)) {
      const v = node.querySelector('.video')
      v.src = d.videoUrl
      show(v, true)
    }
    node.querySelector('.hook').textContent = d.hook
    const ol = node.querySelector('.beats')
    for (const b of d.beats || []) {
      const li = document.createElement('li')
      li.textContent = b.voiceover
      if (b.onScreenText) {
        const s = document.createElement('span')
        s.className = 'ost'
        s.textContent = 'On screen: ' + b.onScreenText
        li.appendChild(s)
      }
      ol.appendChild(li)
    }
    if (!ol.children.length) show(ol, false)
    node.querySelector('.cta').textContent = d.cta ? 'Ends with: ' + d.cta : ''
    const tags = (d.hashtags || []).map((h) => (h.startsWith('#') ? h : '#' + h)).join(' ')
    node.querySelector('.caption').textContent = [d.caption, tags].filter(Boolean).join('\n')

    const actions = node.querySelector('.actions')
    const decided = node.querySelector('.decided')
    if (!decidable) {
      show(actions, false)
      kind.classList.add(d.status === 'approved' ? 'ok' : 'err')
      kind.textContent += d.status === 'approved' ? ' · approved' : ' · changes asked'
      decided.textContent =
        (d.decidedBy ? d.decidedBy + ', ' : '') + (d.decidedAt ? fmtDate(d.decidedAt) : '') + (d.comment ? '\n"' + d.comment + '"' : '')
      decided.style.whiteSpace = 'pre-wrap'
      return node
    }
    show(decided, false)
    const comment = node.querySelector('.comment')
    const msg = node.querySelector('.msg')
    const approve = node.querySelector('.approve')
    const changes = node.querySelector('.changes')
    async function decide(decision) {
      msg.textContent = ''
      if (decision === 'changes' && !comment.value.trim()) {
        msg.textContent = 'Say what should change.'
        comment.focus()
        return
      }
      approve.disabled = changes.disabled = true
      try {
        await api('drafts/' + d.id + '/decision', { method: 'POST', body: { decision, comment: comment.value.trim() || undefined } })
        node.remove()
        updateCount(-1)
      } catch (err) {
        if (handleAuthError(err)) return
        msg.textContent = err.message
        approve.disabled = changes.disabled = false
        if (err.status === 409) loadDrafts()
      }
    }
    approve.addEventListener('click', () => decide('approved'))
    changes.addEventListener('click', () => decide('changes'))
    return node
  }

  let waitingCount = 0
  function updateCount(delta) {
    waitingCount = Math.max(0, waitingCount + delta)
    $('#count').textContent = waitingCount ? String(waitingCount) : ''
    if (!waitingCount) emptyDrafts()
  }
  function emptyDrafts() {
    const box = $('#drafts')
    if (box.children.length) return
    const p = document.createElement('p')
    p.className = 'card muted'
    p.textContent = 'Nothing to approve right now.'
    box.appendChild(p)
  }

  async function loadDrafts() {
    const box = $('#drafts')
    try {
      const { drafts } = await api('drafts')
      box.replaceChildren()
      const waiting = drafts.filter((d) => d.status === 'waiting')
      waiting.sort((a, b) => (a.slot || '9').localeCompare(b.slot || '9'))
      for (const d of waiting) box.appendChild(renderDraft(d, true))
      waitingCount = waiting.length
      $('#count').textContent = waitingCount ? String(waitingCount) : ''
      emptyDrafts()
    } catch (err) {
      if (handleAuthError(err)) return
      box.textContent = err.message
    }
  }

  async function loadHistory() {
    const box = $('#history')
    try {
      const { drafts } = await api('drafts')
      box.replaceChildren()
      const done = drafts.filter((d) => d.status !== 'waiting')
      done.sort((a, b) => (b.decidedAt || '').localeCompare(a.decidedAt || ''))
      for (const d of done) box.appendChild(renderDraft(d, false))
      if (!done.length) {
        const p = document.createElement('p')
        p.className = 'card muted'
        p.textContent = 'Nothing decided yet.'
        box.appendChild(p)
      }
    } catch (err) {
      if (handleAuthError(err)) return
      box.textContent = err.message
    }
  }

  // ---------- briefs ----------
  const BRIEF_STATUS = { new: 'Sent', received: 'Seen by your agency', started: 'Being made', declined: 'Not taken up' }
  async function loadBriefs() {
    const box = $('#briefs')
    try {
      const { briefs } = await api('briefs')
      box.replaceChildren()
      for (const b of briefs) {
        const card = document.createElement('article')
        card.className = 'card stack'
        const row = document.createElement('div')
        row.className = 'row'
        const tag = document.createElement('span')
        tag.className = 'tag' + (b.status === 'started' ? ' ok' : b.status === 'declined' ? ' err' : '')
        tag.textContent = BRIEF_STATUS[b.status] || b.status
        const meta = document.createElement('span')
        meta.className = 'muted grow'
        meta.textContent = b.count + (b.count === 1 ? ' video' : ' videos') + ' · ' + b.userName + ', ' + fmtDate(b.createdAt)
        row.append(tag, meta)
        const p = document.createElement('p')
        p.style.margin = '0'
        p.style.whiteSpace = 'pre-wrap'
        p.textContent = b.prompt
        card.append(row, p)
        if (b.note) {
          const n = document.createElement('p')
          n.className = 'muted'
          n.style.margin = '0'
          n.textContent = 'Note: ' + b.note
          card.appendChild(n)
        }
        box.appendChild(card)
      }
      if (!briefs.length) {
        const p = document.createElement('p')
        p.className = 'muted'
        p.textContent = 'No briefs yet.'
        box.appendChild(p)
      }
    } catch (err) {
      if (handleAuthError(err)) return
      box.textContent = err.message
    }
  }

  // ---------- wiring ----------
  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault()
    const f = e.currentTarget
    const btn = f.querySelector('button')
    $('#login-error').textContent = ''
    btn.disabled = true
    try {
      const data = await api('login', { method: 'POST', body: { email: f.email.value, password: f.password.value } })
      user = data.user
      f.password.value = ''
      showApp()
    } catch (err) {
      $('#login-error').textContent = err.message
    } finally {
      btn.disabled = false
    }
  })

  $('#logout').addEventListener('click', async () => {
    try {
      await api('logout', { method: 'POST' })
    } catch {
      // ignore
    }
    showLogin()
  })

  document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => selectTab(b.dataset.tab)))

  $('#brief-form').addEventListener('submit', async (e) => {
    e.preventDefault()
    const f = e.currentTarget
    const btn = f.querySelector('button')
    const msg = $('#brief-msg')
    msg.textContent = ''
    btn.disabled = true
    try {
      await api('briefs', { method: 'POST', body: { prompt: f.prompt.value, count: Number(f.count.value) || 1 } })
      f.prompt.value = ''
      f.count.value = '1'
      msg.textContent = 'Sent. Your agency will see it and the drafts will come back here.'
      loadBriefs()
    } catch (err) {
      if (handleAuthError(err)) return
      msg.textContent = err.message
    } finally {
      btn.disabled = false
    }
  })

  $('#password-form').addEventListener('submit', async (e) => {
    e.preventDefault()
    const f = e.currentTarget
    const msg = $('#password-msg')
    msg.textContent = ''
    try {
      await api('password', { method: 'POST', body: { current: f.current.value, next: f.next.value } })
      f.reset()
      showLogin()
      $('#login-error').textContent = 'Password changed. Log in with the new one.'
    } catch (err) {
      if (err.status === 401) return showLogin()
      msg.textContent = err.message
    }
  })

  // ---------- start ----------
  api('me')
    .then((data) => {
      user = data.user
      showApp()
    })
    .catch(() => showLogin())
})()
