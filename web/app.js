const $ = (selector) => document.querySelector(selector)
const state = {
    csrf: '',
    page: 'overview',
    player: null,
    resource: null,
    resourceMeta: null,
    commands: [],
    command: '',
    history: [],
    historyIndex: 0,
    playerPage: 1,
    resourcePage: 1,
    recordPage: 1,
    mailLimits: null,
    mailUnsent: false,
    assetPage: 1,
    taskPage: 1,
    draft: null,
    busy: false,
    refreshBusy: false,
    accountProfile: null,
    accountPlayerId: null,
    rollbackBackup: null,
    accountBusy: false,
    petAppearanceLoading: false,
    assetKind: 'items',
    assetSelection: null,
    assetVersion: '',
    bulkKeys: new Set(),
    group: new Map(),
    saveView: 'profile',
    taskSelection: null,
}
const titles = {
    overview: '服务概览',
    players: '玩家管理',
    saves: '存档管理',
    resources: '资源发放',
    generation: '奇波生成',
    'pet-editor': '奇波属性调整',
    'world-collection': '采集与产出倍数',
    mail: '邮件发送',
    gifts: '兑换管理',
    openings: '活动卡池',
    tasks: '任务流程',
    commands: '快捷 GM',
    records: '操作记录',
}
const PLAYER_KEY = 'lurukaps-gm-player'
const DRAFT_KEY = 'lurukaps-gm-draft'
const MAIL_KEY = 'lurukaps-gm-mail'
const GIFT_KEY = 'lurukaps-gm-gift'
const OPENING_KEY = 'lurukaps-gm-opening'
const AVATAR = '/gm/assets/starborn-female-avatar-v1.webp'
const kinds = {
    3: '物品',
    10: '货币',
    1: '角色',
    5: '奇波',
    9: '灵子',
    33: '装备',
    14: '奇波蛋',
    25: '骑鞍',
    41: '载具',
    39: '角色皮肤',
    34: '服装',
    37: '奇波皮肤',
    40: '宿舍装扮',
    26: '名片装扮',
    17: '称号',
    28: '图鉴读物',
    13: '家园建筑',
    20: '任务物品',
}
const mobileNavigation = matchMedia('(max-width: 800px)')
function setNavigation(open = false) {
    $('#sidebar').classList.toggle('open', open)
    $('#sidebar').inert = mobileNavigation.matches && !open
    $('#menu').setAttribute('aria-expanded', String(open))
}
mobileNavigation.addEventListener('change', () => setNavigation())
setNavigation()
function el(tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
}
function button(text, action, className = 'secondary') {
    const node = el('button', className, text)
    node.type = 'button'
    node.addEventListener('click', () => Promise.resolve(action()).catch(showError))
    return node
}
function svgIcon(symbol, className) {
    const namespace = 'http://www.w3.org/2000/svg'
    const node = document.createElementNS(namespace, 'svg')
    node.setAttribute('class', className)
    node.setAttribute('viewBox', '0 0 24 24')
    node.setAttribute('aria-hidden', 'true')
    node.setAttribute('focusable', 'false')
    const use = document.createElementNS(namespace, 'use')
    use.setAttribute('href', `/gm/assets/menu-icons.svg#${symbol}`)
    node.append(use)
    return node
}
let playerSelectSerial = 0,
    pickerSerial = 0
let previewMotionToken = 0
let previewClosing = false
function showPreviewDialog() {
    const dialog = $('#preview-dialog'),
        backdrop = $('#modal-backdrop')
    ++previewMotionToken
    previewClosing = false
    dialog.removeAttribute('data-state')
    backdrop.removeAttribute('data-state')
    backdrop.hidden = false
    if (!dialog.open) dialog.showModal()
}
function waitPreviewExit(dialog) {
    return new Promise((resolve) => {
        let timer
        const done = (event) => {
            if (event && (event.target !== dialog || event.animationName !== 'preview-exit')) return
            clearTimeout(timer)
            dialog.removeEventListener('animationend', done)
            dialog.removeEventListener('animationcancel', done)
            resolve()
        }
        dialog.addEventListener('animationend', done)
        dialog.addEventListener('animationcancel', done)
        // Cleanup still completes if motion preferences change or an animation
        // is interrupted while the dialog is closing.
        timer = setTimeout(done, 240)
    })
}
async function closePreviewDialog(immediate = false) {
    if (previewClosing && !immediate) return
    const dialog = $('#preview-dialog'),
        backdrop = $('#modal-backdrop')
    const pose = getComputedStyle(dialog),
        shade = getComputedStyle(backdrop)
    const token = ++previewMotionToken
    previewClosing = true
    if (dialog.open && !immediate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        dialog.style.setProperty('--preview-exit-opacity', pose.opacity)
        dialog.style.setProperty('--preview-exit-transform', pose.transform)
        backdrop.style.setProperty('--preview-exit-opacity', shade.opacity)
        const finished = waitPreviewExit(dialog)
        dialog.dataset.state = 'closing'
        backdrop.dataset.state = 'closing'
        await finished
    }
    if (token !== previewMotionToken) return
    if (dialog.open) dialog.close()
    backdrop.hidden = true
    dialog.removeAttribute('data-state')
    backdrop.removeAttribute('data-state')
    previewClosing = false
}

let noticeTimer = 0
function dismissNotice() {
    clearTimeout(noticeTimer)
    $('#notice').hidden = true
}
function notice(message, failure = false) {
    clearTimeout(noticeTimer)
    $('#notice').hidden = false
    $('#notice').classList.toggle('failure', failure)
    $('#notice-text').textContent = message
    // Failures stay until dismissed because they may need follow-up.
    if (!failure) noticeTimer = setTimeout(dismissNotice, 8000)
}
function showError(error) {
    notice(error.message || '请求失败，请稍后重试。', true)
}
function showLogin() {
    state.csrf = ''
    state.draft = null
    closePicker()
    dismissNotice()
    answerDiscard(false)
    void closePreviewDialog(true)
    $('#workspace').hidden = true
    $('#login-screen').hidden = false
}
// The session ended on its own: keep the player and every editor so work can go on after login.
function sessionExpired() {
    if (state.csrf) {
        const changes = unsavedChanges(allEditors)
        $('#login-notice').hidden = false
        $('#login-notice').textContent = changes.length
            ? `登录已失效。重新登录后可继续编辑未保存的修改：\n${changes.join('\n')}`
            : '登录已失效，请重新登录。'
    }
    showLogin()
}
function loggedOut() {
    state.player = null
    state.resource = null
    state.command = ''
    clearMail()
    sessionStorage.removeItem(MAIL_KEY)
    closeGift()
    sessionStorage.removeItem(GIFT_KEY)
    selectOpening(null)
    sessionStorage.removeItem(OPENING_KEY)
    state.history = []
    state.pickSignature = ''
    state.resourceMeta = null
    sessionStorage.removeItem(PLAYER_KEY)
    sessionStorage.removeItem(DRAFT_KEY)
    draftReady = true
    renderResourceChoice()
    resetPetAppearance()
    state.rollbackBackup = null
    renderPlayer()
    $('#login-notice').hidden = true
    showLogin()
}
async function api(path, body) {
    let response
    try {
        response = await fetch(`/api/admin/${path}`, {
            method: body === undefined ? 'GET' : 'POST',
            credentials: 'same-origin',
            headers: body === undefined ? {} : { 'content-type': 'application/json', 'x-csrf-token': state.csrf },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
    } catch {
        throw new Error('网络连接中断。若正在执行操作，请保留本次请求并重试查询，勿新建相同发放。')
    }
    const data = await response.json()
    if (!response.ok) {
        if (response.status === 401) sessionExpired()
        const error = new Error(data.message || '请求失败')
        error.status = response.status
        error.data = data
        throw error
    }
    return data
}
function badge(player) {
    if (player.ban) return el('span', 'badge banned', '已封禁')
    return el('span', `badge${player.online ? '' : ' offline'}`, player.online ? '在线' : '离线')
}
function empty(container, text, action) {
    const node = el('div', 'empty-state', text)
    if (action) node.append(action)
    container.replaceChildren(node)
}
function needPlayer(container) {
    empty(
        container,
        '请先选择目标玩家。',
        button('选择玩家', () => openPicker(), 'primary'),
    )
}
// Keep the previous rows visible while a list reloads, so live search does not flicker.
async function whileLoading(container, text, load) {
    const stale = container.childElementCount > 0 && !container.querySelector(':scope > .empty-state')
    if (stale) container.setAttribute('aria-busy', 'true')
    else empty(container, text)
    const placeholder = container.firstChild
    try {
        return await load()
    } catch (error) {
        if (!stale && container.firstChild === placeholder) empty(container, '读取失败，请稍后重试。')
        throw error
    } finally {
        container.removeAttribute('aria-busy')
    }
}
function liveSearch(input, action) {
    let timer = 0
    const schedule = () => {
        clearTimeout(timer)
        timer = setTimeout(() => state.csrf && Promise.resolve(action()).catch(showError), 300)
    }
    input.addEventListener('input', (event) => {
        if (!event.isComposing) schedule()
    })
    input.addEventListener('compositionend', schedule)
}
function playerRow(player, onSelect) {
    const selected = state.player?.id === player.id,
        row = button('', () => onSelect(player.id), 'player-row'),
        avatar = el('img', 'avatar'),
        copy = el('span', 'player-copy')
    avatar.src = AVATAR
    avatar.alt = ''
    row.dataset.player = String(player.id)
    row.setAttribute('aria-pressed', String(selected))
    copy.append(el('strong', '', player.name || '未命名玩家'), el('small', '', `UID ${player.id} · Lv.${player.level}`))
    row.append(avatar, copy, badge(player))
    if (selected) row.append(svgIcon('ui-check', 'icon selected-icon'))
    return row
}
// Save categories that list something other than owned items, with their names.
const editorKinds = {
    activities: '活动',
    limits: '次数限制',
    gacha: '卡池保底',
    technology: '家园科技',
    progress: '等级进度',
    dungeons: '副本进度',
}
// Editors keep their edits while other pages are open, so all of them are checked by default.
// These drafts do not belong to a player, so only leaving the page counts for them.
const serverEditors = ['gift', 'opening']
const allEditors = ['account', 'asset', 'task', 'mail', ...serverEditors]
function unsavedChanges(kinds = ['account', 'asset', 'task']) {
    const account = Object.keys(accountChanges()).length,
        asset = Object.keys(assetChanges()).length,
        task = state.taskSelection
    const labels = {
        account: account && `基础资料：${account} 项`,
        asset:
            asset &&
            `${{ items: '背包物品', pets: '奇波', heroes: '角色', souls: '灵子', ornaments: '装备', ...editorKinds }[state.assetSelection.kind]}「${state.assetSelection.item.name}」：${asset} 项`,
        task: task && taskSnapshot() !== task.snapshot && `任务「${task.item.name}」的流程设置`,
        mail: state.mailUnsent && mailLabel(mailEditor.input()),
        gift: giftChanged() && giftLabel(giftInput().code),
        opening: openingChanged() && openingLabel(opening.row),
    }
    return kinds.map((kind) => labels[kind]).filter(Boolean)
}
let discardAnswer = null
// Resolves to true when nothing would be lost or the user agrees to lose it.
async function confirmDiscard(action, kinds) {
    const changes = unsavedChanges(kinds)
    if (!changes.length) return true
    const dialog = $('#discard-dialog')
    $('#discard-text').textContent =
        `${state.player && !kinds?.every((kind) => serverEditors.includes(kind)) ? `${state.player.name || '未命名玩家'}（UID ${state.player.id}）的` : ''}以下修改尚未保存，${action}后会丢失：`
    $('#discard-list').replaceChildren(...changes.map((text) => el('li', '', text)))
    dialog.showModal()
    return new Promise((resolve) => {
        discardAnswer = resolve
    })
}
// Answer directly: the dialog's close event is asynchronous, so a late one could
// otherwise be taken as the answer to the next question.
function answerDiscard(agreed) {
    const answer = discardAnswer
    discardAnswer = null
    $('#discard-dialog').close()
    answer?.(agreed)
}
// Until the stored draft has been restored, nothing on this page may replace it.
let draftReady = false
function storedDraft() {
    const draft = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? 'null')
    return draft?.format === 1 ? draft : null
}
function saveDraft() {
    saveMail()
    saveGift()
    saveOpening()
    if (!draftReady) return
    const labels = unsavedChanges()
    if (!labels.length) {
        sessionStorage.removeItem(DRAFT_KEY)
        return
    }
    const pairs = (changes, before) =>
        Object.entries(changes).map(([key, value]) => ({ key, before: before[key], value }))
    const account = pairs(accountChanges(), state.accountProfile?.values),
        { assetSelection: asset, taskSelection: task } = state
    const assetFields = pairs(assetChanges(), asset?.item.values)
    sessionStorage.setItem(
        DRAFT_KEY,
        JSON.stringify({
            format: 1,
            playerId: state.player.id,
            labels,
            account: account.length ? account : null,
            asset: assetFields.length
                ? {
                      kind: asset.kind,
                      key: asset.item.key,
                      name: asset.item.name,
                      page: state.assetPage,
                      petEditor: state.page === 'pet-editor',
                      fields: assetFields,
                  }
                : null,
            task:
                task && taskSnapshot() !== task.snapshot
                    ? {
                          id: task.item.id,
                          name: task.item.name,
                          page: state.taskPage,
                          before: task.snapshot,
                          value: taskSnapshot(),
                      }
                    : null,
        }),
    )
}
// Only fields that still hold the value the user started from are filled in again.
function restoreFields(form, fields, current, blocked) {
    const skipped = []
    for (const { key, before, value } of fields) {
        const node = form.elements.namedItem(key)
        const label = node?.closest('label')?.querySelector('span')?.textContent ?? key
        if (!node || current[key] !== before || blocked(key)) {
            skipped.push(
                typeof value === 'boolean' || node?.tagName === 'SELECT' ? label : `${label}（填写的是 ${value}）`,
            )
            continue
        }
        if (node.type === 'checkbox') node.checked = value
        else node.value = String(value)
        node.dispatchEvent(new Event('input', { bubbles: true }))
    }
    return skipped
}
async function restoreDraft(draft) {
    const id = draft.playerId,
        skipped = []
    // A missing entry is final; other failures keep the draft for another try.
    const load = async (name, action) => {
        try {
            await action()
            return true
        } catch (error) {
            if (error.status !== 404) throw error
            skipped.push(`${name}：已不存在`)
            return false
        }
    }
    if (draft.account) {
        state.saveView = 'profile'
        await readAccountProfile()
        if (!state.accountProfile) throw new Error($('#account-error').textContent || '读取玩家资料失败')
        const { values, fieldReasons } = state.accountProfile
        skipped.push(
            ...restoreFields(
                $('#account-editor'),
                draft.account,
                values,
                (key) => state.player.online && !!fieldReasons?.[key],
            ).map((text) => `基础资料 · ${text}`),
        )
    }
    if (draft.asset) {
        const { kind, key, name, fields, page } = draft.asset
        if (draft.asset.petEditor) state.page = 'pet-editor'
        Object.assign(state, { saveView: 'assets', assetKind: kind, assetPage: page })
        if (await load(name, () => loadAsset(id, kind, key))) {
            const { item } = state.assetSelection
            skipped.push(
                ...restoreFields(
                    $('#asset-editor'),
                    fields,
                    item.values,
                    (field) =>
                        !item.canEdit ||
                        !!lockedReason(
                            item.fields.find((row) => row.key === field),
                            state.player.online,
                        ),
                ).map((text) => `${name} · ${text}`),
            )
        }
    }
    if (draft.task) {
        const { id: taskId, name, before, value, page } = draft.task
        state.taskPage = page
        if (await load(`任务「${name}」`, () => loadTask(id, taskId))) {
            // A task is saved as a whole, so it is restored only onto the same progress.
            if (taskSnapshot() !== before) skipped.push(`任务「${name}」的流程设置`)
            else {
                const [status, trace, ...nodes] = JSON.parse(value)
                $('#task-status').value = status
                $('#task-trace').checked = trace
                taskFields().forEach((node, index) => {
                    node.value = nodes[index][1]
                })
                taskControls()
            }
        }
    }
    renderPlayer()
    return skipped
}
async function selectPlayer(id) {
    if (state.accountBusy) throw new Error('正在处理当前玩家，请稍候再切换。')
    if (state.player && state.player.id !== id && !(await confirmDiscard('切换玩家'))) return
    const serial = ++playerSelectSerial
    const player = await api(`players/${id}`)
    if (serial !== playerSelectSerial) return
    state.player = player
    sessionStorage.setItem(PLAYER_KEY, String(id))
    renderPlayer()
    if (state.page === 'saves') await loadSaves()
    if (state.page === 'pet-editor') await Promise.all([loadAssets(), readPetBackup()])
    if (state.page === 'tasks') await loadTasks()
}
function closePicker() {
    ++pickerSerial
    $('#player-picker').hidden = true
    $('#target-button').setAttribute('aria-expanded', 'false')
}
function openPicker(hint = '') {
    dismissNotice()
    $('#picker-hint').textContent = hint
    $('#player-picker').hidden = false
    $('#target-button').setAttribute('aria-expanded', 'true')
    $('#picker-query').value = ''
    $('#picker-list').replaceChildren()
    $('#picker-query').focus()
    return loadPicker()
}
let pickerPage = null
async function loadPicker() {
    if ($('#player-picker').hidden) return
    const serial = ++pickerSerial,
        list = $('#picker-list'),
        query = $('#picker-query').value.trim()
    pickerPage = null
    const result = await whileLoading(list, '正在查找玩家…', () => pickerPlayers(query, 1))
    if (serial !== pickerSerial) return
    list.replaceChildren()
    list.scrollTop = 0
    pickerPage = { query, page: 0, loading: false }
    showPickerPlayers(result)
    if (!result.items.length) empty(list, '没有找到玩家，试试其他 UID 或昵称。')
}
function pickerPlayers(query, page) {
    return api(`players?online=first&page=${page}&q=${encodeURIComponent(query)}`)
}
function showPickerPlayers(result) {
    const list = $('#picker-list'),
        // The order moves when somebody logs in or out between two pages.
        shown = new Set([...list.querySelectorAll('.player-row')].map((row) => Number(row.dataset.player)))
    list.append(
        ...result.items
            .filter((player) => !shown.has(player.id))
            .map((player) =>
                playerRow(player, async (id) => {
                    closePicker()
                    $('#target-button').focus()
                    await selectPlayer(id)
                }),
            ),
    )
    pickerPage.page = result.page
    pickerPage.more = result.page * 20 < result.total
    $('#picker-more').hidden = result.total <= 20
    $('#picker-more').textContent = pickerPage.more
        ? `已显示 ${list.childElementCount} / ${result.total} 位玩家，向下滚动继续加载。`
        : `共 ${result.total} 位玩家，已全部显示。`
}
// Reaching the end of the list fetches the next page.
async function continuePicker() {
    const list = $('#picker-list'),
        current = pickerPage
    if (!current?.more || current.loading || list.scrollHeight - list.scrollTop - list.clientHeight > 160) return
    current.loading = true
    try {
        const result = await pickerPlayers(current.query, current.page + 1)
        if (pickerPage === current && !$('#player-picker').hidden) showPickerPlayers(result)
    } finally {
        current.loading = false
    }
}
function paginate(container, result, size, callback) {
    const count = Math.max(1, Math.ceil(result.total / size))
    const prev = button('上一页', () => callback(result.page - 1)),
        next = button('下一页', () => callback(result.page + 1))
    prev.disabled = result.page <= 1
    next.disabled = result.page >= count
    container.replaceChildren(el('span', '', `共 ${result.total} 项 · ${result.page} / ${count} 页`), prev, next)
}
async function navigate(page) {
    if (!titles[page]) page = 'overview'
    const previous = state.page,
        enteringPet = page === 'pet-editor' && previous !== 'pet-editor',
        leavingPet = previous === 'pet-editor' && page !== 'pet-editor'
    if (enteringPet && !(await confirmDiscard('切换到奇波属性调整', ['account', 'asset']))) {
        if (location.hash.slice(1) !== previous) history.replaceState(null, '', '#' + previous)
        return
    }
    if (leavingPet && !(await confirmDiscard('离开奇波属性调整', ['asset']))) {
        if (location.hash.slice(1) !== previous) history.replaceState(null, '', '#' + previous)
        return
    }
    if (leavingPet) resetPetEditorState()
    state.page = page
    dismissNotice()
    closePicker()
    location.hash = page
    const panel = `panel-${page === 'pet-editor' ? 'saves' : page}`
    for (const node of document.querySelectorAll('.panel')) node.hidden = node.id !== panel
    for (const node of document.querySelectorAll('[data-page]')) {
        node.classList.toggle('active', node.dataset.page === page)
        if (node.dataset.page === page) node.setAttribute('aria-current', 'page')
        else node.removeAttribute('aria-current')
    }
    $('#page-title').textContent = titles[page]
    document.title = `${titles[page]} · LurukaPS GM`
    $('#target').hidden = ['generation', 'world-collection'].includes(page)
    setNavigation()
    window.scrollTo(0, 0)
    if (page === 'players') await loadPlayers(state.playerPage)
    if (page === 'resources') await loadResources(state.resourcePage)
    if (page === 'generation') await loadGeneration()
    if (page === 'world-collection') await loadWorldCollectionMultiplier()
    if (page === 'mail') await mailEditor.load(mailEditor.page)
    if (page === 'gifts') await loadGiftPage()
    if (page === 'openings') await loadOpenings()
    if (page === 'records') await loadRecords(state.recordPage)
    if (page === 'tasks') await loadTasks(state.taskPage)
    if (page === 'saves') await loadSaves()
    if (page === 'pet-editor') {
        if (enteringPet) await selectSaveView('assets', 'pets', true)
        else await loadSaves()
        await readPetBackup()
    }
    if (page === 'overview') await refresh()
}
const generationFields = $('#generation-fields')
const generationSettings = ['aptitude', 'geneCount', 'geneQuality', 'scoreRolls']
const generationInputs = ['普通', '异色', '闪光', '闪光异色', '星彩', '闪光星彩'].map((name, index) => {
    const label = el('label')
    const input = el('input')
    Object.assign(input, {
        id: 'gen-weight-' + index,
        type: 'number',
        min: '0',
        max: '100',
        step: '0.01',
        required: true,
    })
    label.append(el('span', '', name + ' (%)'), input)
    $('#gen-probabilities').append(label)
    return input
})
for (const [index, key] of generationSettings.entries()) {
    const max = [9, 8, 5, 10][index]
    for (let n = key === 'scoreRolls' ? 1 : 0; n <= max; n++) {
        const unit = [' 级', ' 个', ' 级', ' 次'][index]
        $('#gen-' + key).add(new Option(n ? n + unit : '按原规则', String(n)))
    }
}
let generationSaved,
    generationBusy = false
function generationMessage(text, invalid = false) {
    $('#gen-status').textContent = text
    $('#gen-status').classList.toggle('invalid', invalid)
}
function readGeneration() {
    return {
        revision: generationSaved?.revision,
        wild: $('#gen-wild').checked,
        hatch: $('#gen-hatch').checked,
        weights: generationInputs.map((input) => Math.round(input.valueAsNumber * 100)),
        ...Object.fromEntries(generationSettings.map((key) => [key, Number($('#gen-' + key).value)])),
    }
}
function checkGeneration() {
    const draft = readGeneration()
    const total = draft.weights.reduce((a, b) => a + b, 0)
    const valid = total === 10000 && generationInputs.every((input) => input.validity.valid)
    $('#gen-total').textContent = Number.isFinite(total) ? '合计 ' + (total / 100).toFixed(2) + '%' : '请填写所有概率'
    $('#gen-total').classList.toggle('invalid', !valid)
    const changed = JSON.stringify(draft) !== JSON.stringify(generationSaved)
    $('#gen-save').disabled = !valid || !changed
    generationMessage(
        !valid
            ? '每项填写 0 至 100，最多两位小数，合计需为 100%。'
            : changed
              ? '有未保存的修改，保存后将对所有玩家生效。'
              : '当前显示的是已保存的设置。',
        !valid,
    )
}
function renderGeneration(value) {
    $('#gen-wild').checked = value.wild
    $('#gen-hatch').checked = value.hatch
    generationInputs.forEach((input, i) => {
        input.value = value.weights[i] / 100
    })
    for (const key of generationSettings) $('#gen-' + key).value = value[key]
    checkGeneration()
}
async function loadGeneration(body) {
    if (generationBusy) return
    generationBusy = generationFields.disabled = $('#gen-reload').disabled = true
    if (!body) generationSaved = null
    generationMessage(body ? '正在保存…' : '正在读取设置…')
    try {
        const value = await api('pet-generation', body)
        generationSaved = value
        $('#gen-version').textContent = '已保存版本 ' + value.revision
        renderGeneration(value)
        generationSaved = readGeneration()
        generationMessage(body ? '已保存，新生成的奇波将使用这套设置。' : '当前显示的是已保存的设置。')
    } catch (error) {
        generationMessage(error.message, true)
    } finally {
        generationBusy = $('#gen-reload').disabled = false
        generationFields.disabled = !generationSaved
    }
}
$('#generation-form').addEventListener('input', checkGeneration)
$('#generation-form').addEventListener('submit', (event) => {
    event.preventDefault()
    checkGeneration()
    if (!$('#gen-save').disabled && !generationFields.disabled) void loadGeneration(readGeneration())
})
$('#gen-reload').addEventListener('click', () => loadGeneration())
$('#gen-preset').addEventListener('click', () =>
    renderGeneration({
        wild: true,
        hatch: true,
        weights: [0, 0, 0, 5000, 0, 5000],
        aptitude: 9,
        geneCount: 8,
        geneQuality: 5,
        scoreRolls: 5,
    }),
)
$('#gen-original').addEventListener('click', () => renderGeneration({ ...readGeneration(), wild: false, hatch: false }))
const worldCollectionFields = $('#world-collection-fields'),
    worldCollectionEnabled = $('#wc-enabled'),
    worldCollectionSelect = $('#wc-multiplier'),
    dungeonChestEnabled = $('#dc-enabled'),
    dungeonChestSelect = $('#dc-multiplier'),
    hatchSpeedEnabled = $('#hs-enabled'),
    hatchSpeedSelect = $('#hs-multiplier')
let worldCollectionSaved,
    worldCollectionBusy = false
function worldCollectionMessage(text, invalid = false) {
    $('#wc-status').textContent = text
    $('#wc-status').classList.toggle('invalid', invalid)
}
function readWorldCollectionMultiplier() {
    return {
        revision: worldCollectionSaved?.revision,
        enabled: worldCollectionEnabled.checked,
        multiplier: Number(worldCollectionSelect.value),
        dungeonChestEnabled: dungeonChestEnabled.checked,
        dungeonChestMultiplier: Number(dungeonChestSelect.value),
        hatchSpeedEnabled: hatchSpeedEnabled.checked,
        hatchSpeedMultiplier: Number(hatchSpeedSelect.value),
    }
}
function checkWorldCollectionMultiplier() {
    const draft = readWorldCollectionMultiplier(),
        collectionValid = Number.isSafeInteger(draft.multiplier) && draft.multiplier >= 1 && draft.multiplier <= 20,
        dungeonChestValid = [10, 20].includes(draft.dungeonChestMultiplier),
        hatchSpeedValid = [10, 20].includes(draft.hatchSpeedMultiplier),
        valid = collectionValid && dungeonChestValid && hatchSpeedValid,
        unchanged = JSON.stringify(draft) === JSON.stringify(worldCollectionSaved)
    $('#wc-preview').textContent = collectionValid
        ? draft.enabled
            ? `已启用：产出 × ${draft.multiplier}`
            : '当前关闭：保持原倍率 1 倍'
        : '倍率无效'
    $('#dc-preview').textContent = dungeonChestValid
        ? draft.dungeonChestEnabled
            ? `已启用：宝箱奖励 × ${draft.dungeonChestMultiplier}`
            : '当前关闭：保持原倍率 1 倍'
        : '倍率无效'
    $('#hs-preview').textContent = hatchSpeedValid
        ? draft.hatchSpeedEnabled
            ? `已启用：孵化速度 × ${draft.hatchSpeedMultiplier}`
            : '当前关闭：保持原速 1 倍'
        : '倍率无效'
    $('#wc-save').disabled = !valid || unchanged
    worldCollectionMessage(
        !collectionValid
            ? '采集与产出倍率必须为 1 至 20 的整数。'
            : !dungeonChestValid
              ? '副本宝箱奖励倍率只能为 10 或 20。'
              : !hatchSpeedValid
                ? '孵化加速倍率只能为 10 或 20。'
                : unchanged
                  ? '当前显示的是已保存的设置。'
                  : '有未保存的修改，保存后对所有玩家后续采集、牧场与农田领取和孵化生效。',
        !valid,
    )
}
function renderWorldCollectionMultiplier(value) {
    if (![...worldCollectionSelect.options].some((option) => Number(option.value) === value.multiplier))
        worldCollectionSelect.add(new Option(`${value.multiplier} 倍`, String(value.multiplier)))
    worldCollectionEnabled.checked = value.enabled
    worldCollectionSelect.value = String(value.multiplier)
    dungeonChestEnabled.checked = value.dungeonChestEnabled
    dungeonChestSelect.value = String(value.dungeonChestMultiplier)
    hatchSpeedEnabled.checked = value.hatchSpeedEnabled
    hatchSpeedSelect.value = String(value.hatchSpeedMultiplier)
    $('#wc-version').textContent = '已保存版本 ' + value.revision
    checkWorldCollectionMultiplier()
}
async function loadWorldCollectionMultiplier(body) {
    if (worldCollectionBusy) return
    worldCollectionBusy = worldCollectionFields.disabled = $('#wc-reload').disabled = true
    if (!body) worldCollectionSaved = null
    worldCollectionMessage(body ? '正在保存…' : '正在读取设置…')
    try {
        const value = await api('world-collection-multiplier', body)
        worldCollectionSaved = value
        renderWorldCollectionMultiplier(value)
        worldCollectionSaved = readWorldCollectionMultiplier()
        worldCollectionMessage(
            body
                ? `已保存：采集与产出${value.enabled ? ` × ${value.multiplier}` : '已关闭'}；副本宝箱奖励${value.dungeonChestEnabled ? ` × ${value.dungeonChestMultiplier}` : '已关闭'}；孵化加速${value.hatchSpeedEnabled ? ` × ${value.hatchSpeedMultiplier}` : '已关闭'}。`
                : '当前显示的是已保存的设置。',
        )
    } catch (error) {
        worldCollectionMessage(error.message, true)
    } finally {
        worldCollectionBusy = $('#wc-reload').disabled = false
        worldCollectionFields.disabled = !worldCollectionSaved
    }
}
$('#world-collection-multiplier-form').addEventListener('input', checkWorldCollectionMultiplier)
$('#world-collection-multiplier-form').addEventListener('change', checkWorldCollectionMultiplier)
$('#world-collection-multiplier-form').addEventListener('submit', (event) => {
    event.preventDefault()
    checkWorldCollectionMultiplier()
    if (!$('#wc-save').disabled && !worldCollectionFields.disabled)
        void loadWorldCollectionMultiplier(readWorldCollectionMultiplier())
})
$('#wc-reload').addEventListener('click', () => loadWorldCollectionMultiplier())
function renderPlayer() {
    const player = state.player
    $('#target-name').textContent = player ? player.name || '未命名玩家' : '选择目标玩家'
    $('#target-meta').textContent = player ? `UID ${player.id} · Lv.${player.level}` : '尚未选择'
    $('#target-button').classList.toggle('unselected', !player)
    $('#target-button').classList.toggle('online', !!player?.online)
    $('#target-button').title = player
        ? `${player.name || '未命名玩家'} · UID ${player.id} · ${player.online ? '在线' : '离线'}，点击切换`
        : ''
    $('#overview-player').textContent = player ? '切换玩家' : '选择玩家'
    $('#player-detail').hidden = !player
    $('#player-empty').hidden = !!player
    $('#save-empty').hidden = !!player
    $('#save-workspace').hidden = !player
    if (!player && !$('#save-empty').childElementCount) needPlayer($('#save-empty'))
    renderGrantTarget()
    renderMailTarget()
    renderCommandHint()
    if (commandPick?.perPlayer && commandPick.player !== player?.id) commandPick.reload().catch(showError)
    for (const row of document.querySelectorAll('#player-list .player-row')) {
        const selected = Number(row.dataset.player) === player?.id
        row.setAttribute('aria-pressed', String(selected))
        if (!selected) row.querySelector('.selected-icon')?.remove()
        else if (!row.querySelector('.selected-icon')) row.append(svgIcon('ui-check', 'icon selected-icon'))
    }
    if (state.accountPlayerId !== (player?.id ?? null)) {
        state.accountPlayerId = player?.id ?? null
        state.accountProfile = null
        state.assetPage = state.taskPage = 1
        petBackup = null
        ++petBackupSerial
        $('#pet-backup-time').textContent = ''
        $('#pet-feedback').hidden = true
        $('#pet-feedback').textContent = ''
        $('#pet-rollback-box').hidden = true
        $('#account-editor').reset()
        $('#account-editor').hidden = true
        $('#backup-file').value = ''
        $('#account-error').textContent = ''
        $('#asset-search').reset()
        clearBulk()
        resetAssetEditor()
        resetTaskEditor()
        $('#asset-error').textContent = ''
        for (const id of ['#asset-list', '#asset-pages', '#task-list', '#task-pages']) $(id).replaceChildren()
    }
    $('#edit-player').disabled = !player || state.accountBusy
    $('#import-backup').disabled = !player || player.online || state.accountBusy
    $('#export-backup').disabled = !player || state.accountBusy
    $('#copy-save').disabled = !player || state.accountBusy
    for (const node of document.querySelectorAll('#account-editor input,#account-editor textarea')) {
        const profile = state.accountProfile
        const reason =
            node.name === 'stamina' && profile?.staminaCap === null
                ? '玩家首次登录后才能修改体力'
                : player?.online && profile?.fieldReasons?.[node.name]
        node.disabled = !player || !!reason
        node.title = reason || ''
        node.readOnly = state.accountBusy
    }
    $('#task-save').disabled = $('#task-release').disabled =
        !player ||
        state.accountBusy ||
        !state.taskSelection?.item.editable ||
        (player.online && !state.taskSelection.item.onlineEditable)
    $('#asset-delete').disabled =
        !player ||
        (player.online && !state.assetSelection?.item.onlineDelete) ||
        state.accountBusy ||
        !state.assetSelection ||
        !!state.assetSelection.item.deleteReason
    $('#pet-rollback').disabled =
        !player || player.online || state.accountBusy || !petBackup?.checksum || petBackup.id !== player.id
    $('#pet-refresh').disabled = !player || state.accountBusy
    for (const node of document.querySelectorAll('#asset-fields input,#asset-fields select')) {
        const field = state.assetSelection?.item.fields.find((field) => field.key === node.name)
        const reason = lockedReason(field, player?.online)
        node.disabled = !player || state.accountBusy || !state.assetSelection?.item.canEdit || !!reason
        node.title = reason || ''
    }
    const palette = $('#asset-editor').elements.namedItem('colorful')
    if (palette) {
        const field = state.assetSelection?.item.fields.find((field) => field.key === 'colorful')
        const reason = lockedReason(field, player?.online)
        palette.disabled =
            !player ||
            state.accountBusy ||
            !state.assetSelection?.item.canEdit ||
            !!reason ||
            ![4, 5].includes(Number($('#asset-editor').elements.special.value))
        palette.title = reason || ''
    }
    $('#account-status').textContent = player?.online
        ? '玩家在线，支持资料和资产属性修改；任务编辑限普通世界已接任务，删除与恢复需离线。'
        : '编辑与恢复下次登录生效。备份仅恢复到当前UID。'
    renderChanges()
    renderBulk()
    const petQuickBlocked = !player || state.accountBusy || player.online || !state.assetSelection?.item.canEdit
    for (const node of document.querySelectorAll('#pet-quick button')) node.disabled = petQuickBlocked
    if (!player) return
    $('#detail-name').textContent = player.name || '未命名玩家'
    $('#detail-meta').textContent = `UID ${player.id} · ${player.online ? '在线' : '离线'}`
    renderBan(player)
    $('#detail-grid').replaceChildren(
        ...[
            ['等级', player.level],
            ['地图', player.mapId],
            ['尤尼', player.gold?.toLocaleString('zh-CN')],
            ['秘虹晶', player.diamond?.toLocaleString('zh-CN')],
            ['角色', player.heroes],
            ['奇波', player.pets],
            ['灵子', player.essences],
        ].map(([label, value]) => {
            const item = el('div')
            item.append(el('dt', '', label), el('dd', '', String(value ?? '—')))
            return item
        }),
    )
}
function accountChanges() {
    const profile = state.accountProfile,
        changes = {}
    if (!profile) return changes
    for (const [key, before] of Object.entries(profile.values)) {
        const node = $('#account-editor').elements[key]
        if (!node || node.disabled) continue
        const text = ['name', 'sign'].includes(key)
        // Textareas normalise line endings, which is not an edit by itself.
        const original = text ? String(before).replace(/\r\n?/g, '\n') : before
        const value = text ? node.value : Number(node.value)
        if (value !== original) changes[key] = value
    }
    return changes
}
// Why a field cannot be edited, at all or only while its player is online.
function lockedReason(field, online) {
    if (online && state.page === 'pet-editor') return '奇波属性调整要求玩家离线，请先退出游戏'
    return field?.reason || (online && field?.onlineReason) || ''
}
function assetChanges() {
    const changes = {}
    for (const field of state.assetSelection?.item.fields ?? []) {
        if (lockedReason(field, state.player?.online)) continue
        const node = $('#asset-editor').elements.namedItem(field.key)
        const value =
            field.type === 'boolean'
                ? node.checked
                : ['number', 'select'].includes(field.type)
                  ? Number(node.value)
                  : node.value
        if (value !== state.assetSelection.item.values[field.key]) changes[field.key] = value
    }
    return changes
}
function markChanges(kind, changes, ready) {
    const count = Object.keys(changes).length
    const petEditor = kind === 'asset' && state.page === 'pet-editor',
        readOnly = petEditor && !!state.player?.online
    const verb = petEditor ? '保存修改' : '预览修改'
    for (const node of $(`#${kind}-editor`).elements)
        if (node.name) node.closest('label')?.classList.toggle('changed', Object.hasOwn(changes, node.name))
    $(`#${kind}-save`).textContent = count ? `${verb}（${count} 项）` : verb
    $(`#${kind}-save`).disabled = $(`#${kind}-revert`).disabled = !ready || state.accountBusy || !count || readOnly
}
function renderChanges() {
    markChanges('account', accountChanges(), !!state.accountProfile)
    markChanges('asset', assetChanges(), !!state.assetSelection?.item.canEdit)
}
function revertChanges(kind) {
    const values = kind === 'account' ? state.accountProfile?.values : state.assetSelection?.item.values
    for (const [key, value] of Object.entries(values ?? {})) {
        const node = $(`#${kind}-editor`).elements.namedItem(key)
        if (!node) continue
        if (node.type === 'checkbox') node.checked = value
        else node.value = String(value)
        // The skill summary listens to input; change would also reset linked experience.
        node.dispatchEvent(new Event('input', { bubbles: true }))
    }
    renderPlayer()
}
function downloadBackup(backup, prefix = 'backup') {
    const blob = new Blob([JSON.stringify(backup)], { type: 'application/json' })
    const url = URL.createObjectURL(blob),
        anchor = el('a')
    anchor.href = url
    anchor.download = `lurukaps-${prefix}-${backup.playerId}-${backup.exportedAt.replace(/[:.]/g, '-')}.json`
    document.body.append(anchor)
    anchor.click()
    anchor.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
}
async function accountTask(action, errorTarget = '#account-error') {
    if (state.accountBusy || !state.player) return
    state.accountBusy = true
    const feedback = $(errorTarget)
    feedback.textContent = ''
    feedback.classList.remove('success')
    renderPlayer()
    try {
        await action(state.player.id)
    } catch (error) {
        feedback.textContent = error.message
    } finally {
        state.accountBusy = false
        renderPlayer()
    }
}
function previewRows(rows) {
    $('#preview-content').replaceChildren(
        ...rows.map(([title, value, tone]) => {
            const row = el('div', `preview-row${tone ? ' ' + tone : ''}`),
                text = String(value),
                change = text.split(' → ')
            const content = el('strong', '', change.length === 2 ? undefined : text)
            if (change.length === 2)
                content.append(el('span', 'before', change[0]), ' → ', el('span', 'after', change[1]))
            row.append(el('span', '', title), content)
            return row
        }),
    )
}
async function accountPreview(id, kind, input) {
    const result = await api(`players/${id}/${kind}-preview`, input)
    if (state.player?.id !== id) return
    showAccountPreview(id, kind, state.player.name, result, input)
}
function showAccountPreview(id, kind, name, result, input) {
    const overwrites = ['restore', 'copy'].includes(kind),
        source = { task: '影响', copy: '覆盖警告', asset: '未包含' }[kind] ?? '来源提示',
        warnings = result.warnings.map((text) => [source, text, 'warning'])
    state.draft = {
        account: true,
        accountKind: kind,
        playerId: id,
        token: result.token,
        requestId: requestId(),
        confirmed: true,
    }
    state.rollbackBackup = result.rollbackBackup ?? null
    previewRows([
        ['目标玩家', `${name || '未命名玩家'} · UID ${id}`],
        [
            '操作',
            result.actionLabel ||
                (kind === 'edit'
                    ? '修改资料'
                    : kind === 'asset'
                      ? input.operation.action === 'delete'
                          ? '删除资产实例'
                          : '修改资产属性'
                      : '恢复个人存档'),
        ],
        // What gets overwritten must be visible without scrolling.
        ...(kind === 'copy' ? [...warnings, ...result.summary] : [...result.summary, ...warnings]),
        ['生效方式', result.online ? '保存后向在线客户端推送；预览5分钟有效' : '保存后，下次登录同步；预览5分钟有效'],
    ])
    $('#download-rollback').hidden = !state.rollbackBackup
    $('#download-rollback').textContent = overwrites ? '先下载覆盖前备份' : '先下载修改前备份'
    $('#download-rollback').classList.remove('done')
    $('#risk-row').hidden = false
    $('#risk-check').checked = false
    $('#risk-check').required = true
    $('#risk-check').disabled = !!state.rollbackBackup
    $('#risk-label').textContent = state.rollbackBackup
        ? !overwrites
            ? '我已保存修改前备份，确认目标玩家与本次修改'
            : '我已保存覆盖前备份，确认覆盖该玩家的个人存档'
        : '确认目标玩家与修改内容'
    $('#execute-error').textContent = ''
    $('#execute-button').textContent = '确认执行'
    $('#execute-button').disabled = !!state.rollbackBackup
    showPreviewDialog()
}
// Heroes and pets ticked in the list, kept while turning pages.
const bulkKinds = ['heroes', 'pets']
function clearBulk() {
    state.bulkKeys.clear()
    for (const box of document.querySelectorAll('.asset-check input')) box.checked = false
    renderBulk()
}
function renderBulk() {
    const form = $('#bulk-form'),
        heroes = state.assetKind === 'heroes',
        count = state.bulkKeys.size
    form.hidden = !bulkKinds.includes(state.assetKind)
    form.elements.grade.closest('label').hidden = !heroes
    $('#bulk-count').textContent = count ? `已选 ${count} 个` : '在下方勾选，可跨页'
    $('#bulk-clear').hidden = !count
    $('#bulk-note').textContent = heroes
        ? '等级、突破、技能和星赐拉到玩家等级允许的上限，不消耗材料。'
        : '等级、资质和技能拉到玩家等级允许的上限，不消耗材料。'
    $('#bulk-save').disabled = !count || state.accountBusy
    $('#bulk-all').disabled = state.accountBusy
}
async function previewBulk(keys) {
    if (!(await confirmDiscard('保存本次操作'))) return
    const { favor, grade } = $('#bulk-form').elements
    const options = { favor: favor.checked, ...(state.assetKind === 'heroes' ? { grade: grade.checked } : {}) }
    await accountTask(
        (id) =>
            accountPreview(id, 'asset', {
                version: state.assetVersion,
                operation: { kind: state.assetKind, action: 'full', keys, options },
            }),
        '#asset-error',
    )
}
let assetListSerial = 0,
    assetDetailSerial = 0
function resetAssetEditor() {
    ++assetDetailSerial
    state.assetSelection = null
    $('#asset-editor').hidden = true
    $('#asset-fields').replaceChildren()
    $('#pet-quick').hidden = true
    $('#pet-quick').replaceChildren()
    $('#asset-save').disabled = $('#asset-delete').disabled = true
    $('#save-selection').hidden = state.saveView !== 'assets'
    for (const row of document.querySelectorAll('.asset-row')) row.setAttribute('aria-pressed', 'false')
}
let accountDetailSerial = 0
function renderSaveView() {
    const assets = state.saveView === 'assets'
    const petEditor = state.page === 'pet-editor'
    $('#panel-saves').classList.toggle('pet-mode', petEditor)
    $('#pet-editor-tools').hidden = !petEditor
    $('#account-tools').hidden = state.saveView !== 'profile'
    $('#backup-tools').hidden = state.saveView !== 'backup'
    $('#asset-tools').hidden = !assets
    $('#save-selection').hidden = !assets || !!state.assetSelection
    $('#save-layout').classList.toggle('single', !assets)
    for (const node of document.querySelectorAll('[data-save-view], [data-asset-kind]')) {
        const active = node.dataset.saveView
            ? node.dataset.saveView === state.saveView
            : assets && node.dataset.assetKind === state.assetKind
        node.setAttribute('aria-pressed', String(active))
    }
    for (const tabs of document.querySelectorAll('[data-save-tabs]')) {
        const open = tabs.querySelector('[aria-pressed="true"]')
        tabs.hidden = !open
        saveGroup(tabs).setAttribute('aria-pressed', String(!!open))
        // Returning to a group opens the tab last used in it.
        if (open) tabs.dataset.last = open.dataset.assetKind
    }
}
function saveGroup(tabs) {
    return $(`[data-save-group="${tabs.dataset.saveTabs}"]`)
}
async function readAccountProfile() {
    const serial = ++accountDetailSerial
    await accountTask(async (id) => {
        const profile = await api(`players/${id}/profile`)
        if (state.player?.id !== id || serial !== accountDetailSerial || state.saveView !== 'profile') return
        state.player.online = profile.online
        state.accountProfile = profile
        for (const [key, value] of Object.entries(profile.values))
            $('#account-editor').elements[key].value = String(value)
        $('#account-editor').elements.level.max = String(profile.maxLevel)
        const known = profile.staminaCap !== null
        $('#stamina-label').textContent = known
            ? `体力（自然恢复至 ${profile.staminaCap}）`
            : '体力（玩家首次登录后可改）'
        if (!known) $('#account-editor').elements.stamina.value = ''
        $('#account-editor').hidden = false
    })
}
async function loadSaves() {
    renderSaveView()
    if (!state.player) return
    if (state.saveView === 'assets') await loadAssets(state.assetPage).catch(assetError)
    else if (state.saveView === 'profile' && !state.accountProfile) await readAccountProfile()
}
async function selectSaveView(view, kind = state.assetKind, force = false) {
    const editors = ['account', 'asset'],
        current = view === state.saveView && (view !== 'assets' || kind === state.assetKind)
    // Pressing the tab that is already open must not reset an unfinished edit.
    if (current && unsavedChanges(editors).length && !force) return
    if (!force && !(await confirmDiscard('切换存档类别', editors))) return
    ++accountDetailSerial
    ++assetListSerial
    state.saveView = view
    state.assetKind = kind
    clearBulk()
    state.assetPage = 1
    $('#asset-list').replaceChildren()
    $('#asset-pages').replaceChildren()
    state.accountProfile = null
    $('#account-editor').hidden = true
    $('#account-error').textContent = $('#asset-error').textContent = ''
    $('#asset-search').reset()
    resetAssetEditor()
    await loadSaves()
}
function assetError(error) {
    $('#asset-error').textContent = error.message
}
async function loadAssets(page = 1) {
    if (!state.player) return
    const id = state.player.id,
        kind = state.assetKind,
        serial = ++assetListSerial
    state.assetPage = page
    renderSaveView()
    const query = new FormData($('#asset-search')).get('query')
    const result = await whileLoading($('#asset-list'), '正在读取已有实例…', () =>
        api(`players/${id}/assets?kind=${kind}&page=${page}&q=${encodeURIComponent(query)}`),
    )
    if (
        serial !== assetListSerial ||
        state.player?.id !== id ||
        state.assetKind !== kind ||
        state.saveView !== 'assets'
    )
        return
    state.player.online = result.online
    state.assetVersion = result.version
    $('#asset-list').replaceChildren(
        ...result.items.map((item) => {
            const row = button('', () => chooseAsset(id, kind, item.key).catch(assetError), 'list-row asset-row')
            row.dataset.key = item.key
            row.setAttribute('aria-pressed', String(state.assetSelection?.item.key === item.key))
            row.append(
                el('strong', '', item.name),
                el(
                    'small',
                    '',
                    ['limits', 'technology', 'progress', 'dungeons'].includes(kind)
                        ? item.detail
                        : `${item.detail} · ID ${item.configId}`,
                ),
                ...(Object.hasOwn(editorKinds, kind) ? [] : [el('small', '', `实例 ${item.key}`)]),
            )
            return bulkKinds.includes(kind) ? checkedRow(row, item) : row
        }),
    )
    if (!result.items.length) empty($('#asset-list'), '没有匹配的已有实例。新增资源请使用资源发放。')
    paginate($('#asset-pages'), result, 20, (page) => loadAssets(page).catch(assetError))
    renderPlayer()
}
function tickedRow(row, name, checked, onChange) {
    const line = el('div', 'asset-line'),
        label = el('label', 'asset-check'),
        box = el('input')
    box.type = 'checkbox'
    box.checked = checked
    box.setAttribute('aria-label', `勾选${name}`)
    box.addEventListener('change', () => onChange(box.checked))
    label.append(box)
    line.append(label, row)
    return line
}
function checkedRow(row, { key, name }) {
    return tickedRow(row, name, state.bulkKeys.has(key), (on) => {
        if (on) state.bulkKeys.add(key)
        else state.bulkKeys.delete(key)
        renderBulk()
    })
}
async function chooseAsset(id, kind, key) {
    if (state.assetSelection?.item.key === key && unsavedChanges(['asset']).length) return
    if (await confirmDiscard('切换实例', ['asset'])) await loadAsset(id, kind, key)
}
async function loadAsset(id, kind, key) {
    const petEditor = state.page === 'pet-editor'
    resetAssetEditor()
    const serial = assetDetailSerial
    $('#asset-error').textContent = ''
    const result = await api(`players/${id}/assets?kind=${kind}&key=${encodeURIComponent(key)}`)
    if (
        serial !== assetDetailSerial ||
        state.player?.id !== id ||
        state.assetKind !== kind ||
        state.saveView !== 'assets'
    )
        return
    state.player.online = result.online
    state.assetSelection = { id, kind, version: result.version, item: result.item }
    for (const row of document.querySelectorAll('.asset-row'))
        row.setAttribute('aria-pressed', String(row.dataset.key === String(key)))
    $('#save-selection').hidden = true
    const item = result.item,
        form = $('#asset-editor')
    $('#asset-title').textContent = item.name
    $('#asset-identity').textContent =
        kind === 'activities'
            ? `活动 ID ${item.configId}`
            : kind === 'gacha'
              ? `卡池 ID ${item.configId} · ${item.detail}`
              : Object.hasOwn(editorKinds, kind)
                ? item.detail
                : `配置ID ${item.configId} · 实例 ${item.key}`
    // Nothing to edit one by one: the entry only offers its reset.
    $('#asset-save').hidden = $('#asset-revert').hidden = !item.fields.length
    $('#asset-delete').textContent = item.deleteLabel ?? '删除该实例'
    $('#asset-note').textContent =
        item.note +
        (petEditor ? ' 改动资质或劳动等级会清零对应培养经验。' : '') +
        (result.online
            ? petEditor
                ? ' 玩家在线，仅可查看。'
                : ' 保存前需下载备份，保存后推送更新；受限字段请查看提示。'
            : petEditor
              ? ' 保存前自动备份至服务端，下次登录生效。'
              : ' 保存需下载修改前备份，下次登录生效。')
    $('#asset-delete-reason').textContent = item.deleteReason
    const groups = new Map()
    const renderedFields = item.fields.map((field) => {
        const label = el('label'),
            input = el(field.type === 'select' ? 'select' : 'input')
        label.append(el('span', '', field.label))
        input.name = field.key
        if (field.type === 'boolean') {
            input.type = 'checkbox'
            input.checked = item.values[field.key]
            label.className = 'check-row field-check'
        } else {
            if (field.type === 'select') {
                input.replaceChildren(
                    ...field.options.map((option) => {
                        const node = el('option', '', option.name + (option.enabled ? '' : `（${option.reason}）`))
                        node.value = String(option.id)
                        node.disabled = !option.enabled
                        return node
                    }),
                )
            } else {
                input.type = field.type
                if (field.type === 'number') {
                    input.min = String(field.min)
                    input.max = String(field.max)
                    input.step = '1'
                }
                if (field.maxLength) input.maxLength = field.maxLength
            }
            input.value = String(item.values[field.key])
            input.required = true
        }
        input.title = lockedReason(field, result.online)
        input.disabled = !item.canEdit || !!input.title
        if (field.type === 'boolean') label.prepend(input)
        else label.append(input)
        if (petEditor && field.type === 'number' && field.max < 10000)
            label.append(el('small', 'muted', '范围 ' + field.min + ' – ' + field.max))
        if (field.group) {
            if (!groups.has(field.group)) {
                const details = el('details', 'asset-field-group'),
                    body = el('div', 'account-fields')
                details.append(el('summary', '', field.group), body)
                // These groups are the editor itself, except the long lists of daily targets and stages.
                details.open =
                    Object.hasOwn(editorKinds, kind) && kind !== 'dungeons' && !/^第 \d+ 天$/.test(field.group)
                groups.set(field.group, { details, body })
            }
            groups.get(field.group).body.append(label)
            return null
        }
        return label
    })
    $('#asset-fields').replaceChildren(...renderedFields.filter(Boolean), ...[...groups.values()].map((g) => g.details))
    if (petEditor) setupPetTools(item, form)
    if (item.skillLevels?.length) {
        const summary = el('section', 'asset-skill-summary'),
            table = el('table')
        summary.append(el('h3', '', '技能等级（只读核对）'))
        const header = el('tr')
        for (const title of ['技能', '基础等级', '星赐加成', '最终等级']) header.append(el('th', '', title))
        const head = el('thead'),
            body = el('tbody')
        head.append(header)
        for (const skill of item.skillLevels) {
            const row = el('tr')
            for (const value of [skill.name, skill.baseLevel, `+${skill.runeBonus}`, skill.effectiveLevel])
                row.append(el('td', '', String(value)))
            body.append(row)
        }
        table.append(head, body)
        summary.append(table)
        $('#asset-fields').append(summary)
        for (const skill of item.skillLevels) {
            const input = form.elements.namedItem('skill' + skill.slot)
            if (input)
                input.addEventListener('input', () => {
                    const value = Number(input.value),
                        target = body.children[item.skillLevels.indexOf(skill)].lastChild
                    target.textContent =
                        Number.isInteger(value) && value >= input.min && value <= input.max
                            ? String(value + skill.runeBonus)
                            : '—'
                })
        }
    }
    const special = form.elements.namedItem('special'),
        palette = form.elements.namedItem('colorful')
    if (special && palette)
        special.addEventListener('change', () => {
            if (![4, 5].includes(Number(special.value))) palette.value = '0'
            renderPlayer()
        })
    for (const [key, exp] of [
        ['level', 'experience'],
        ['favor', 'favorExperience'],
    ]) {
        const node = form.elements.namedItem(key),
            target = form.elements.namedItem(exp)
        if (node && target)
            node.addEventListener('change', () => {
                target.value = '0'
            })
    }
    form.hidden = false
    renderPlayer()
    if (matchMedia('(max-width: 1050px)').matches) form.scrollIntoView({ block: 'start' })
}
async function previewAsset(action) {
    if (state.page === 'pet-editor') {
        if (action !== 'update' || state.assetSelection?.kind !== 'pets') return
        await accountTask(async (id) => {
            const selected = state.assetSelection
            if (!selected || selected.id !== id) throw new Error('请重新选择奇波。')
            const operation = { kind: selected.kind, key: selected.item.key, action }
            operation.changes = assetChanges()
            if (!Object.keys(operation.changes).length) throw new Error('请先修改奇波属性。')
            await persistPet(id, 'pet-save', { version: selected.version, operation }, selected.item.key)
        }, '#asset-error')
        return
    }
    if (!(await confirmDiscard('保存本次操作', ['account', 'task']))) return
    await accountTask(async (id) => {
        const selected = state.assetSelection
        if (!selected || selected.id !== id) throw new Error('请重新选择实例。')
        const operation = { kind: selected.kind, key: selected.item.key, action }
        if (action === 'update') {
            operation.changes = assetChanges()
        }
        await accountPreview(id, 'asset', { version: selected.version, operation })
    }, '#asset-error')
}
let petBackup = null,
    petBackupSerial = 0
function resetPetEditorState() {
    ++petBackupSerial
    petBackup = null
    $('#pet-feedback').hidden = true
    $('#pet-feedback').textContent = ''
    $('#pet-feedback').className = 'muted'
    $('#pet-rollback-box').hidden = true
    $('#pet-backup-time').textContent = ''
    ++accountDetailSerial
    ++assetListSerial
    state.accountProfile = null
    state.saveView = 'profile'
    state.assetKind = 'items'
    state.assetPage = 1
    $('#account-editor').hidden = true
    $('#asset-error').textContent = ''
    resetAssetEditor()
}
async function readPetBackup() {
    const id = state.player?.id,
        serial = ++petBackupSerial
    petBackup = null
    $('#pet-rollback').disabled = true
    if (state.page !== 'pet-editor' || !id) {
        $('#pet-rollback-box').hidden = true
        if (!id) $('#pet-backup-time').textContent = ''
        return
    }
    $('#pet-rollback-box').hidden = false
    const label = $('#pet-backup-time')
    label.textContent = '正在检查备份…'
    try {
        const info = await api('players/' + id + '/pet-backup')
        if (serial !== petBackupSerial || state.player?.id !== id || state.page !== 'pet-editor') return
        petBackup = { id, ...info }
        label.textContent = info.exportedAt
            ? '最近一次修改前的备份 · ' + new Date(info.exportedAt).toLocaleString('zh-CN', { hour12: false })
            : '暂无可用的奇波修改备份'
        renderPlayer()
    } catch (error) {
        if (serial === petBackupSerial) label.textContent = '无法读取备份 · ' + error.message
    }
}
async function persistPet(id, action, body, key) {
    const here = () => state.page === 'pet-editor' && state.player?.id === id
    const feedback = $('#pet-feedback')
    const localMessage = $('#asset-error')
    localMessage.classList.remove('success')
    if (key) localMessage.textContent = '正在自动备份并保存…'
    feedback.hidden = false
    feedback.className = 'muted'
    feedback.textContent = '正在备份当前存档…'
    try {
        const result = await api('players/' + id + '/' + action, body)
        if (!here()) return
        feedback.className = 'success'
        feedback.textContent = result.message + '，已自动备份。重新登录游戏后生效。'
    } catch (error) {
        if (here()) {
            feedback.className = 'error'
            feedback.textContent = error.message
            if (key) localMessage.textContent = error.message
            await readPetBackup()
        }
        return
    }
    resetAssetEditor()
    state.accountProfile = null
    await Promise.all([readPetBackup(), loadAssets()])
    if (key && here()) {
        await loadAsset(id, 'pets', key)
        if (here() && state.assetSelection?.item.key === key) {
            localMessage.classList.add('success')
            localMessage.textContent = feedback.textContent
        }
    }
}
function setupPetTools(item, form) {
    const bar = $('#pet-quick')
    bar.replaceChildren()
    for (const [title, pattern] of [
        ['满级', /^level$/],
        ['满好感', /^favor$/],
        ['满饱食', /^satiety$/],
        ['六维拉满', /^potential/],
        ['技能拉满', /^petSkill/],
        ['劳动拉满', /^laborGrade/],
    ]) {
        const fields = item.fields.filter((field) => pattern.test(field.key) && field.type === 'number')
        if (!fields.length) continue
        bar.append(
            button(title, () => {
                for (const field of fields) {
                    const input = form.elements.namedItem(field.key)
                    if (!input || input.disabled || input.valueAsNumber === field.max) continue
                    input.value = field.max
                    input.dispatchEvent(new Event('change', { bubbles: true }))
                    const group = input.closest('details')
                    if (group) group.open = true
                }
            }),
        )
    }
    bar.append(button('撤销未保存修改', () => loadAsset(state.player.id, 'pets', item.key).catch(assetError)))
    const genes = [...form.querySelectorAll('select[name^="gene"]')]
    if (genes.length) {
        const search = el('input')
        search.type = 'search'
        search.placeholder = '筛选基因名称、ID 或稀有度'
        search.setAttribute('aria-label', search.placeholder)
        search.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') event.preventDefault()
        })
        search.addEventListener('input', () => {
            const text = search.value.trim().toLowerCase()
            for (const gene of genes)
                for (const option of gene.options)
                    option.hidden =
                        !option.selected && option.value !== '0' && !option.textContent.toLowerCase().includes(text)
        })
        genes[0].closest('details')?.querySelector('summary')?.after(search)
    }
    bar.hidden = false
}
let taskListSerial = 0,
    taskDetailSerial = 0
const taskStates = { unaccepted: '未接取', active: '进行中', completed: '已完成' }
function resetTaskEditor() {
    ++taskDetailSerial
    state.taskSelection = null
    $('#task-detail').hidden = true
    $('#task-empty').hidden = false
    $('#task-nodes').replaceChildren()
    for (const row of document.querySelectorAll('.task-list-entry')) row.setAttribute('aria-pressed', 'false')
}
async function loadTasks(page = 1) {
    if (!state.player) {
        needPlayer($('#task-list'))
        $('#task-pages').replaceChildren()
        resetTaskEditor()
        return
    }
    const id = state.player.id,
        serial = ++taskListSerial,
        form = new FormData($('#task-search'))
    state.taskPage = page
    const result = await whileLoading($('#task-list'), '正在读取任务…', () =>
        api(
            `players/${id}/tasks?page=${page}&type=${form.get('type')}&status=${form.get('status')}&q=${encodeURIComponent(form.get('query'))}`,
        ),
    )
    if (serial !== taskListSerial || state.player?.id !== id) return
    const type = $('#task-search select[name="type"]'),
        selected = type.value
    type.replaceChildren(
        el('option', '', '全部类别'),
        ...result.types.map((row) => {
            const node = el('option', '', row.name)
            node.value = String(row.id)
            return node
        }),
    )
    type.options[0].value = ''
    type.value = selected
    $('#task-list').replaceChildren(
        ...result.items.map((task) => {
            const node = button('', () => chooseTask(id, task.id).catch(showError), 'list-row task-list-entry')
            node.dataset.task = String(task.id)
            node.setAttribute('aria-pressed', String(state.taskSelection?.item.id === task.id))
            node.append(
                el('strong', '', task.name),
                el('span', `badge task-${task.status}`, taskStates[task.status]),
                el('small', '', `${task.typeName} · ID ${task.id}`),
            )
            return node
        }),
    )
    if (!result.items.length) empty($('#task-list'), '没有匹配的任务。')
    paginate($('#task-pages'), result, 20, (page) => loadTasks(page).catch(showError))
}
function taskControls() {
    const selection = state.taskSelection,
        active = $('#task-status').value === 'active'
    const online = !!state.player?.online
    const disabled = !selection?.item.editable || (online && !selection.item.onlineEditable)
    $('#task-status').disabled = disabled || online
    $('#task-trace').disabled = disabled || !active
    for (const row of document.querySelectorAll('.task-node')) {
        const select = row.querySelector('.task-node-state')
        const node = selection?.item.nodes.find((node) => node.id === Number(select.dataset.node))
        row.dataset.state = active ? select.value : ''
        select.disabled = disabled || !active || (online && node?.state === 'finished')
        select.title = online ? node?.onlineReason || '' : ''
        for (const input of row.querySelectorAll('.task-goal'))
            input.disabled = disabled || !active || select.value !== 'active' || input.dataset.supported !== 'true'
    }
    $('#task-save').disabled = $('#task-release').disabled = disabled || state.accountBusy
    $('#task-locate').disabled = !document.querySelector('.task-node[data-state="active"]')
}
function taskFields() {
    return [...document.querySelectorAll('.task-node-state, .task-goal')]
}
function taskSnapshot() {
    return JSON.stringify([
        $('#task-status').value,
        $('#task-trace').checked,
        ...taskFields().map((node) => [Number(node.dataset.node), node.value]),
    ])
}
function locateTaskNode() {
    const node = document.querySelector('.task-node[data-state="active"]')
    if (!node) return
    if ($('#task-node-query').value) {
        $('#task-node-query').value = ''
        filterTaskNodes()
    }
    node.scrollIntoView({
        block: 'center',
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    })
}
function filterTaskNodes() {
    const q = $('#task-node-query').value.toLocaleLowerCase()
    const visible = new Set()
    for (const row of document.querySelectorAll('.task-node')) {
        row.hidden = !row.dataset.search.includes(q)
        if (!row.hidden) visible.add(row.dataset.node)
    }
    for (const connector of document.querySelectorAll('.task-connector'))
        connector.hidden = !visible.has(connector.dataset.from) || !visible.has(connector.dataset.to)
}
async function chooseTask(id, taskId) {
    if (state.taskSelection?.item.id === taskId && unsavedChanges(['task']).length) return
    if (await confirmDiscard('切换任务', ['task'])) await loadTask(id, taskId)
}
async function loadTask(id, taskId) {
    resetTaskEditor()
    const serial = taskDetailSerial
    const result = await api(`players/${id}/tasks?taskId=${taskId}`)
    if (serial !== taskDetailSerial || state.player?.id !== id) return
    const item = result.item
    state.player.online = result.online
    state.taskSelection = { id, version: result.version, item }
    for (const row of document.querySelectorAll('.task-list-entry'))
        row.setAttribute('aria-pressed', String(row.dataset.task === String(taskId)))
    $('#task-title').textContent = item.name
    $('#task-badge').textContent = taskStates[item.status]
    $('#task-badge').className = `badge task-${item.status}`
    $('#task-description').textContent = item.description
    $('#task-context').textContent =
        item.reason ||
        (result.online && item.onlineReason) ||
        `ID ${item.id} · ${item.typeName} · 已完成次数 ${item.completionCount}${result.online ? ' · 在线仅修改当前节点和目标，完成记录保持' : ''}`
    $('#task-error').textContent = ''
    $('#task-node-query').value = ''
    $('#task-status').value = item.status
    $('#task-trace').checked = item.trace
    $('#task-nodes').replaceChildren(
        ...item.nodes.flatMap((node, index) => {
            const row = el('div', 'task-node')
            row.dataset.node = String(node.id)
            row.dataset.search = `${node.id} ${node.name} ${node.typeName}`.toLocaleLowerCase()
            row.append(
                el('strong', '', node.name || node.typeName),
                el(
                    'small',
                    '',
                    `节点 ${node.id}${node.name ? ' · ' + node.typeName : ''} · 后续 ${node.next.join('、') || '无'}${node.reachable === false ? ' · 未连接起点' : ''}`,
                ),
            )
            const select = el('select', 'task-node-state')
            select.dataset.node = String(node.id)
            select.setAttribute('aria-label', `节点${node.id}状态`)
            for (const [value, label] of Object.entries({
                unstarted: '未开始',
                active: '当前节点',
                finished: '已完成',
            })) {
                const option = el('option', '', label)
                option.value = value
                option.disabled =
                    (value === 'active' && (!node.canActivate || (result.online && !!node.onlineReason))) ||
                    (value === 'finished' && (!node.canFinish || result.online))
                select.append(option)
            }
            select.value = node.state
            select.addEventListener('change', () => {
                if (select.value === 'active')
                    for (const other of document.querySelectorAll('.task-node-state'))
                        if (other !== select && other.value === 'active') other.value = 'unstarted'
                $('#task-error').textContent = ''
                taskControls()
            })
            row.append(select)
            const goals = el('div', 'task-goals')
            for (const goal of node.conditions) {
                const label = el('label'),
                    input = el('input', 'task-goal')
                input.type = 'number'
                input.min = '0'
                input.max = String(goal.target ?? 0)
                input.step = '1'
                input.placeholder = '自动'
                input.value = goal.override === null ? '' : String(goal.override)
                input.dataset.node = String(node.id)
                input.dataset.index = String(goal.index)
                input.dataset.supported = String(goal.target !== null)
                label.append(
                    el('span', '', `目标 ${goal.index + 1} · 条件 ${goal.id}`),
                    input,
                    el('small', '', goal.error || `当前 ${goal.value} / 目标 ${goal.target}`),
                )
                goals.append(label)
            }
            if (goals.childElementCount) row.append(goals)
            const previous = item.nodes[index - 1]
            if (previous?.next.includes(node.id)) {
                const connector = el('div', 'task-connector')
                connector.append(svgIcon('task-flow-arrow', 'task-flow-arrow'))
                connector.setAttribute('aria-hidden', 'true')
                connector.dataset.from = String(previous.id)
                connector.dataset.to = String(node.id)
                return [connector, row]
            }
            return [row]
        }),
    )
    $('#task-detail').hidden = false
    $('#task-empty').hidden = true
    if (item.nodes.filter((node) => node.state === 'active').length > 1)
        $('#task-error').textContent = '当前存档有多个当前节点，请重新选择一个后再预览保存。'
    taskControls()
    state.taskSelection.snapshot = taskSnapshot()
    if (matchMedia('(max-width: 1050px)').matches) $('#task-detail').scrollIntoView({ block: 'start' })
}
async function previewTask(release = false) {
    // Clearing the overrides saves only that, so edits to this task would be lost too.
    if (!(await confirmDiscard('保存本次操作', release ? undefined : ['account', 'asset']))) return
    await accountTask(async (id) => {
        const selected = state.taskSelection
        if (!selected || selected.id !== id) throw new Error('请重新选择任务。')
        const operation = { taskId: selected.item.id }
        if (release) operation.release = true
        else {
            operation.status = $('#task-status').value
            if (operation.status === 'active') {
                const states = [...document.querySelectorAll('.task-node-state')]
                operation.activeNodes = states.filter((n) => n.value === 'active').map((n) => Number(n.dataset.node))
                if (operation.activeNodes.length !== 1) throw new Error('进行中的任务必须且只能选择一个“当前节点”。')
                operation.finishedNodes = states
                    .filter((n) => n.value === 'finished')
                    .map((n) => Number(n.dataset.node))
                operation.trace = $('#task-trace').checked
                operation.goals = [...document.querySelectorAll('.task-goal')]
                    .filter(
                        (n) => operation.activeNodes.includes(Number(n.dataset.node)) && n.dataset.supported === 'true',
                    )
                    .map((n) => ({
                        nodeId: Number(n.dataset.node),
                        index: Number(n.dataset.index),
                        value: n.value === '' ? null : Number(n.value),
                    }))
            }
        }
        await accountPreview(id, 'task', { version: selected.version, operation })
    }, '#task-error')
}
async function loadPicks(force = false) {
    const list = $('#overview-players')
    const players = await api('players')
    const picks = [...players.items].sort((a, b) => Number(b.online) - Number(a.online)).slice(0, 5)
    const signature = JSON.stringify([picks, state.player?.id])
    // Do not replace rows under the keyboard focus during background refreshes.
    if (!force && (state.pickSignature === signature || list.contains(document.activeElement))) return
    state.pickSignature = signature
    list.replaceChildren(
        ...picks.map((player) =>
            playerRow(player, async (id) => {
                await selectPlayer(id)
                await loadPicks(true)
                list.querySelector('[aria-pressed="true"]')?.focus()
            }),
        ),
    )
    if (!picks.length) empty(list, '暂无玩家')
}
async function refresh() {
    if (!state.csrf || state.refreshBusy) return
    state.refreshBusy = true
    try {
        const summary = await api('overview')
        const { maintenance } = summary
        renderMaintenance(maintenance)
        $('#service-status').textContent = maintenance ? '维护中' : summary.gmEnabled ? '服务运行中' : 'GM 已关闭'
        $('#service-status').title = `更新于 ${new Date().toLocaleTimeString('zh-CN')}`
        $('#service-status').classList.toggle('warning', !summary.gmEnabled || !!maintenance)
        const cards = [
            ['目标版本', summary.version || '未知', 'status-version'],
            ['在线玩家', summary.online, 'status-online'],
            ['已有玩家', summary.players, 'nav-players'],
            [
                '已运行',
                summary.uptime < 3600
                    ? `${Math.floor(summary.uptime / 60)} 分钟`
                    : `${Math.floor(summary.uptime / 3600)} 小时`,
                'status-uptime',
            ],
        ]
        $('#stats').replaceChildren(
            ...cards.map(([label, value, icon]) => {
                const card = el('article', 'stat')
                card.append(svgIcon(icon, 'stat-icon'), el('small', '', label), el('strong', '', String(value)))
                return card
            }),
        )
        if (state.player) {
            const id = state.player.id
            const player = await api(`players/${id}`)
            if (state.player?.id === id) {
                const changed = state.player.online !== player.online && state.page === 'pet-editor'
                const pending = changed && unsavedChanges(['asset']).length > 0
                state.player = player
                renderPlayer()
                if (changed && !state.accountBusy) {
                    await readPetBackup()
                    if (pending)
                        notice(
                            player.online
                                ? '玩家已上线，未保存的奇波修改仍保留；请退出游戏后再保存。'
                                : '玩家已离线，可以继续保存未提交的奇波修改。',
                            player.online,
                        )
                    else if (state.assetSelection)
                        await loadAsset(id, 'pets', state.assetSelection.item.key).catch(assetError)
                }
            }
        }
        if (state.page === 'overview') await loadPicks()
    } catch (error) {
        $('#service-status').textContent = '连接中断'
        $('#service-status').classList.add('warning')
        if (error.status !== 401) showError(error)
    } finally {
        state.refreshBusy = false
    }
}
let playerSearchVersion = 0,
    resourceSearchVersion = 0
let petAppearanceVersion = 0
function resetPetAppearance() {
    ++petAppearanceVersion
    state.petAppearanceLoading = false
    $('#pet-special-field').hidden = true
    $('#pet-special').disabled = true
    $('#pet-special').replaceChildren()
    $('#pet-special-hint').textContent = ''
}
async function loadPetAppearance(resource) {
    resetPetAppearance()
    if (resource.type !== 5) return
    const version = petAppearanceVersion
    $('#pet-special-field').hidden = false
    $('#pet-special-hint').textContent = '正在读取可用类型…'
    state.petAppearanceLoading = true
    try {
        const result = await api(`pet-appearances?id=${resource.id}`)
        if (version !== petAppearanceVersion) return
        $('#pet-special').replaceChildren(
            ...result.items.map((type) => {
                const option = el('option', '', type.name + (type.enabled ? '' : `（${type.reason}）`))
                option.value = String(type.id)
                option.disabled = !type.enabled
                return option
            }),
        )
        $('#pet-special').value = '0'
        $('#pet-special').disabled = false
        $('#pet-special-hint').textContent = '特殊配色按该奇波的可用配置选取。'
    } catch (error) {
        if (version !== petAppearanceVersion) return
        $('#pet-special-hint').textContent = error.message
        throw error
    } finally {
        if (version === petAppearanceVersion) state.petAppearanceLoading = false
    }
}
// Players ticked in the list for one operation on all of them, kept while
// turning pages and searching.
function groupText() {
    const names = [...state.group.values()]
    return `${names.length} 位玩家：${names.slice(0, 5).join('、')}${names.length > 5 ? ' 等' : ''}`
}
function groupRows() {
    return ['目标玩家', `勾选的 ${groupText()}`, 'warning']
}
function toGroup(form) {
    return $(form).elements.recipients.value === 'group'
}
function renderGroup() {
    const { size } = state.group
    $('#group-count').textContent = size ? `已选 ${size} 位` : '在下方勾选，可跨页'
    $('#group-clear').hidden = !size
    for (const id of ['#group-grant', '#group-mail', '#group-kick']) $(id).disabled = !size
    $('#grant-recipients').hidden = $('#mail-group').hidden = !size
    for (const node of document.querySelectorAll('.group-label')) node.textContent = `所选 ${size} 位玩家`
    if (!size)
        for (const form of ['#grant-form', '#mail-form']) if (toGroup(form)) $(form).elements.recipients.value = 'one'
    renderGrantTarget()
    renderMailTarget()
}
function clearGroup() {
    state.group.clear()
    for (const box of document.querySelectorAll('#player-list .asset-check input')) box.checked = false
    renderGroup()
}
function targetText() {
    const { player } = state
    return player && `${player.name || '未命名玩家'}（UID ${player.id}，${player.online ? '在线' : '离线'}）`
}
function renderGrantTarget() {
    const target = toGroup('#grant-form') ? `勾选的 ${groupText()}` : targetText()
    $('#grant-target').textContent = target ? `发放给 ${target}` : '尚未选择目标玩家。'
}
async function previewGroupGrant(args, label) {
    await loadResourceMeta()
    const warning = resourceTypeInfo(Number(args[0]))?.warning
    state.draft = { path: 'give-many', playerIds: [...state.group.keys()], args, requestId: requestId() }
    previewRows([
        groupRows(),
        ['操作', `每位${label}`],
        ['生效方式', '在线玩家立即收到，其他人下次登录同步'],
        ...(warning ? [['提醒', warning, 'warning']] : []),
    ])
    openSimplePreview(true)
}
function previewGroupKick() {
    state.draft = { path: 'kick-many', playerIds: [...state.group.keys()], requestId: requestId() }
    previewRows([
        groupRows(),
        ['操作', '踢下线'],
        ['生效方式', '在线的立即断开并显示提示，进度会保存，可以马上重新登录；不在线的不受影响'],
    ])
    openSimplePreview(true)
}
async function loadPlayers(page = 1) {
    state.playerPage = page
    const version = ++playerSearchVersion
    const query = new FormData($('#player-search')).get('query')
    const result = await whileLoading($('#player-list'), '正在查找玩家…', () =>
        api(`players?page=${page}&q=${encodeURIComponent(query)}`),
    )
    if (version !== playerSearchVersion) return
    const rows = result.items.map((player) =>
        tickedRow(playerRow(player, selectPlayer), player.name || '未命名玩家', state.group.has(player.id), (on) => {
            if (on) state.group.set(player.id, player.name || '未命名玩家')
            else state.group.delete(player.id)
            renderGroup()
        }),
    )
    $('#player-list').replaceChildren(...rows)
    renderGroup()
    if (!rows.length) empty($('#player-list'), '没有找到玩家，试试其他 UID 或昵称。')
    paginate($('#player-pages'), result, 20, loadPlayers)
}
const quantityPresets = {
    3: [1, 10, 100, 999],
    10: [100, 1000, 10000, 100000],
    5: [1, 5, 10],
    9: [1, 5, 10],
    13: [1, 10, 50],
    14: [1, 5, 10],
    20: [1, 5, 10],
    33: [1, 5, 10],
}
let resourceMetaRequest = null
async function loadResourceMeta() {
    if (state.resourceMeta) return state.resourceMeta
    resourceMetaRequest ??= api('resource-categories').finally(() => {
        resourceMetaRequest = null
    })
    const metadata = await resourceMetaRequest
    if (state.resourceMeta) return state.resourceMeta
    state.resourceMeta = metadata
    renderResourceTypes($('#resource-types'), metadata.types)
    renderResourceTypes($('#mail-resource-types'), metadata.types)
    renderResourceTypes($('#gift-resource-types'), metadata.types)
    $('#resource-search').elements.category.replaceChildren(
        ...metadata.itemCategories.map((row) => {
            const option = el('option', '', row.name)
            option.value = row.id
            return option
        }),
    )
    return metadata
}
function resourceTypeInfo(type) {
    return state.resourceMeta?.types.find((row) => row.id === type)
}
function renderResourceTypes(select, types) {
    const selected = select.value,
        all = el('option', '', '全部类型')
    all.value = '0'
    select.replaceChildren(
        all,
        ...[...new Set(types.map((row) => row.group))].map((name) => {
            const group = el('optgroup')
            group.label = name
            group.append(
                ...types
                    .filter((row) => row.group === name)
                    .map((row) => {
                        const option = el('option', '', row.name)
                        option.value = String(row.id)
                        return option
                    }),
            )
            return group
        }),
    )
    select.value = selected
}
function resourceButton(resource, action) {
    const node = button('', action, 'resource-item')
    node.dataset.rarity = resource.rarity || ''
    node.append(el('strong', '', resource.name))
    if (resource.rarity) node.append(el('span', 'rarity', `稀有度 ${resource.rarity}`))
    node.append(el('small', '', `${resource.categoryName || kinds[resource.type]} · ID ${resource.id}`))
    return node
}
function renderResourceChoice() {
    const resource = state.resource,
        choice = $('#resource-choice')
    $('#grant-form').classList.toggle('has-choice', !!resource)
    choice.dataset.rarity = resource?.rarity || ''
    if (!resource) {
        choice.textContent = '从列表中选择要发放的资源'
        $('#quantity-presets').replaceChildren()
        $('#resource-note').hidden = true
        return
    }
    const info = resourceTypeInfo(resource.type),
        note = info?.warning || info?.note || ''
    $('#resource-note').hidden = !note
    $('#resource-note').textContent = note
    $('#resource-note').classList.toggle('warning', !!info?.warning)
    choice.replaceChildren(
        el('strong', '', resource.name),
        el('small', '', `${resource.categoryName || kinds[resource.type]} · ID ${resource.id}`),
    )
    $('#quantity').value = '1'
    $('#quantity').max = String(info?.maximum ?? 1000000)
    $('#quantity-presets').replaceChildren(
        ...(quantityPresets[resource.type] ?? []).map((value) =>
            button(value.toLocaleString('zh-CN'), () => {
                $('#quantity').value = String(value)
            }),
        ),
    )
}
async function loadResources(page = 1) {
    state.resourcePage = page
    const version = ++resourceSearchVersion
    await loadResourceMeta()
    if (version !== resourceSearchVersion) return
    const commonItems = $('#resource-types').value === '3'
    $('#item-category-field').hidden = !commonItems
    if (!commonItems) $('#resource-search select[name="category"]').value = ''
    const form = new FormData($('#resource-search'))
    const result = await whileLoading($('#resource-list'), '正在读取当前版本资源…', () =>
        api(
            `resources?page=${page}&type=${form.get('type')}&category=${encodeURIComponent(form.get('category') || '')}&q=${encodeURIComponent(form.get('query'))}`,
        ),
    )
    if (version !== resourceSearchVersion) return
    $('#resource-list').replaceChildren(
        ...result.items.map((resource) => {
            const node = resourceButton(resource, async () => {
                state.resource = resource
                for (const item of document.querySelectorAll('#resource-list .resource-item'))
                    item.setAttribute('aria-pressed', String(item === node))
                renderResourceChoice()
                await loadPetAppearance(resource)
            })
            node.setAttribute(
                'aria-pressed',
                String(state.resource?.id === resource.id && state.resource?.type === resource.type),
            )
            return node
        }),
    )
    if (!result.items.length) empty($('#resource-list'), '没有匹配的资源，请调整类别或关键词。')
    paginate($('#resource-pages'), result, 30, loadResources)
}
const commandGroups = [
    ['发放资源', ['item', 'give', 'gold', 'diamond', 'monthcard']],
    ['一键补齐', ['giveall', 'giveallgifts', 'giveallheroes', 'giveallpets', 'unlockallsaddles']],
    ['角色与战斗', ['level', 'statboost', 'catchalways', 'heal', 'duelsp']],
    ['家园', ['finishwait']],
    ['任务与地图', ['tp', 'acceptall', 'cleardevtasks', 'taskgoal', 'unlockmaps', 'unlockpoints']],
]
function commandUsage(definition) {
    return `/${definition.name}${definition.args.map((argument) => (argument.startsWith('可选') ? ` [${argument.replace(/^可选\s*/, '')}]` : ` <${argument}>`)).join('')}`
}
function renderCommandList() {
    const query = $('#command-query').value.trim().toLocaleLowerCase().replace(/^\//, '')
    const known = new Set(commandGroups.flatMap(([, names]) => names))
    // Commands added by the server later still appear, under the last group.
    const groups = [
        ...commandGroups,
        ['其他', state.commands.map((item) => item.name).filter((name) => !known.has(name))],
    ]
    const sections = groups.flatMap(([title, names]) => {
        const items = names
            .map((name) => state.commands.find((item) => item.name === name))
            .filter(
                (item) =>
                    item &&
                    [item.label, item.name, title, ...item.aliases].some((text) =>
                        text.toLocaleLowerCase().includes(query),
                    ),
            )
        if (!items.length) return []
        const section = el('section', 'command-group'),
            grid = el('div', 'command-grid')
        for (const item of items) {
            const node = button('', () => selectCommand(item.name, true), 'list-row command-item')
            node.dataset.command = item.name
            node.setAttribute('aria-pressed', String(item.name === state.command))
            node.append(el('strong', '', item.label), el('code', '', `/${item.name}`))
            if (!item.offline) node.append(el('span', 'tag', '需在线'))
            grid.append(node)
        }
        section.append(el('h2', '', title), grid)
        return [section]
    })
    if (sections.length) $('#command-list').replaceChildren(...sections)
    else empty($('#command-list'), '没有匹配的操作。')
}
// Arguments chosen from a searchable list instead of typed as an ID.
const commandPickers = {
    出生点id: {
        title: '目的地',
        placeholder: '搜索地点、地图或 ID，例如 狼嚎平原',
        missing: '请先从列表中选择目的地。',
        async load(query, page) {
            const result = await api(`teleports?page=${page}&q=${encodeURIComponent(query)}`)
            return {
                ...result,
                empty: '没有匹配的地点，请换个关键词。',
                items: result.items.map((item) => ({
                    value: String(item.id),
                    name: item.name,
                    detail: `${item.map} · ID ${item.id} · 坐标 ${item.position.join(', ')}`,
                    tag: item.warning ? '特殊场景' : item.node ? '传送节点' : '',
                    label: `传送到 ${item.map} · ${item.name}`,
                    warning: item.warning,
                })),
            }
        },
    },
    对决奇波: {
        title: '手牌中的奇波',
        missing: '请先从列表中选择手牌中的奇波。',
        perPlayer: true,
        async load() {
            if (!state.player) return { items: [], empty: '请先选择目标玩家。' }
            const result = await api(`players/${state.player.id}/duel-hand`)
            return {
                empty: result.active
                    ? '手牌中没有可充能的奇波，已上场或已倒下的不能充能。'
                    : '该玩家没有正在进行的奇波对决，请在对决开始后刷新。',
                items: result.items.map((item) => ({
                    value: item.id,
                    name: item.name,
                    detail: `ID ${item.petId}`,
                    tag: '',
                    label: `为 ${item.name} 充满技能能量`,
                    warning: '',
                })),
            }
        },
    },
}
let commandPick = null
function commandPicker(picker, name) {
    const box = el('div', 'command-picker'),
        value = el('input'),
        list = el('div', 'command-picker-list'),
        pages = el('div', 'pagination')
    value.type = 'hidden'
    value.name = name
    const pick = { ...picker, value, choice: null, player: state.player?.id }
    let version = 0
    const load = async (page = 1) => {
        const current = ++version
        const result = await whileLoading(list, '正在读取…', () => picker.load(search?.value.trim() ?? '', page))
        if (current !== version) return
        list.replaceChildren(
            ...result.items.map((item) => {
                const node = button(
                    '',
                    () => {
                        pick.choice = item
                        dismissNotice()
                        value.value = item.value
                        for (const other of list.children) other.setAttribute('aria-pressed', String(other === node))
                    },
                    'list-row',
                )
                node.setAttribute('aria-pressed', String(item.value === value.value))
                node.append(el('strong', '', item.name))
                if (item.tag) node.append(el('span', item.warning ? 'tag' : 'tag plain', item.tag))
                node.append(el('small', '', item.detail))
                return node
            }),
        )
        if (!result.items.length) empty(list, result.empty)
        if (result.total === undefined) pages.replaceChildren(button('刷新', () => pick.reload()))
        else paginate(pages, result, 30, load)
    }
    pick.reload = () => {
        pick.choice = null
        value.value = ''
        pick.player = state.player?.id
        return load()
    }
    let search
    if (picker.placeholder) {
        const label = el('label', 'search-field')
        search = el('input')
        search.type = 'search'
        search.maxLength = 100
        search.placeholder = picker.placeholder
        search.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') event.preventDefault()
        })
        liveSearch(search, () => load())
        label.append(el('span', 'visually-hidden', `搜索${picker.title}`), search)
        box.append(label)
    } else box.append(el('span', 'muted', picker.title))
    box.append(value, list, pages)
    commandPick = pick
    load().catch(showError)
    return box
}
function selectCommand(name, focus = false) {
    const definition = state.commands.find((item) => item.name === name)
    if (!definition) return
    state.command = name
    for (const node of document.querySelectorAll('.command-item'))
        node.setAttribute('aria-pressed', String(node.dataset.command === name))
    $('#command-title').textContent = definition.label
    $('#command-usage').textContent = commandUsage(definition)
    commandPick = null
    $('#command-arguments').replaceChildren(
        ...definition.args.map((argument, index) => {
            const optional = argument.startsWith('可选'),
                title = argument.replace(/^可选\s*/, '')
            if (commandPickers[title]) return commandPicker(commandPickers[title], `arg${index}`)
            const choices = {
                'on|off': [
                    ['on', '开启'],
                    ['off', '关闭'],
                ],
                dev: [
                    ['', '仅正式任务'],
                    ['dev', '包含开发测试任务'],
                ],
                'all|hatch|production|farm': [
                    ['all', '孵化、生产和种植'],
                    ['hatch', '仅孵化'],
                    ['production', '仅生产'],
                    ['farm', '仅种植'],
                ],
            }[title]
            const label = el('label'),
                input = el(choices ? 'select' : 'input')
            label.append(
                el(
                    'span',
                    '',
                    ({ id: 'ID', 'on|off': '状态', dev: '范围', 'all|hatch|production|farm': '范围' }[title] ?? title) +
                        (optional && !choices ? '（可选）' : ''),
                ),
                input,
            )
            input.name = `arg${index}`
            if (choices)
                input.append(
                    ...choices.map(([value, text]) => {
                        const option = el('option', '', text)
                        option.value = value
                        return option
                    }),
                )
            else {
                input.maxLength = 128
                input.required = !optional
                input.autocomplete = 'off'
                input.inputMode = 'numeric'
                if (title === '类型') input.placeholder = '例如 3'
            }
            return label
        }),
    )
    renderCommandHint()
    if (!focus) return
    if (matchMedia('(max-width: 1050px)').matches) $('#command-form').scrollIntoView({ block: 'center' })
    $('#command-form').querySelector('input:not([type=hidden]),select,button').focus({ preventScroll: true })
}
function renderCommandHint() {
    const definition = state.commands.find((item) => item.name === state.command)
    if (!definition) return
    const blocked = !definition.offline && !!state.player && !state.player.online
    $('#command-hint').classList.toggle('blocked', blocked)
    $('#command-hint').textContent = blocked
        ? '当前玩家离线，此操作需要玩家在线。'
        : !definition.offline
          ? '需要玩家在线。'
          : definition.name === 'give'
            ? `可用类型：${Object.entries(kinds)
                  .map(([type, name]) => `${type} ${name}`)
                  .join(' · ')}`
            : '玩家离线时也可执行，下次登录同步。'
}
function renderTerminalHint() {
    const name = $('#terminal-form').elements.command.value.trim().split(/\s+/)[0].toLowerCase().replace(/^\//, '')
    const matches = name
        ? state.commands.filter((item) => [item.name, ...item.aliases].some((text) => text.startsWith(name)))
        : []
    const exact = matches.find((item) => item.name === name || item.aliases.includes(name))
    $('#terminal-hint').textContent = !name
        ? '输入命令名可查看用法，按 ↑ ↓ 调出本次登录用过的命令。'
        : exact
          ? `${commandUsage(exact)}　${exact.label}${exact.offline ? '' : '，需要玩家在线'}`
          : matches.length
            ? `可用命令：${matches
                  .slice(0, 6)
                  .map((item) => '/' + item.name)
                  .join('　')}`
            : '没有匹配的命令。'
}
// Attachments and the resource list they are picked from, shared by mails and gift codes.
// The page's elements carry the same names behind the given prefix.
function attachmentEditor(prefix, changed) {
    const part = (name) => $(`#${prefix}-${name}`)
    const form = part('form').elements
    let version = 0,
        limited = false
    const editor = {
        items: [],
        page: 1,
        input() {
            return {
                sender: form.sender.value,
                title: form.title.value,
                content: form.content.value,
                days: Number(form.days.value),
                attachments: editor.items.map(({ type, id, count }) => ({ type, id, count })),
            }
        },
        fill(input, items) {
            for (const name of ['sender', 'title', 'content', 'days']) form[name].value = String(input[name])
            editor.items = items
            editor.render()
        },
        warning() {
            return editor.items.map((item) => resourceTypeInfo(item.type)?.warning).find(Boolean) ?? ''
        },
        // Preview lines for what the player will receive.
        previewRows(label) {
            return editor.items.map((item, index) => [
                index ? '' : label,
                `${item.name} × ${item.count.toLocaleString('zh-CN')}`,
            ])
        },
        renderCount() {
            const limits = state.mailLimits
            part('count').textContent = limits ? `${form.content.value.length} / ${limits.content}` : ''
            part('attachment-count').textContent =
                editor.items.length && limits ? `${editor.items.length} / ${limits.attachments} 种` : ''
        },
        render() {
            const rows = editor.items.map(attachmentRow)
            part('attachments').replaceChildren(...rows)
            const warning = editor.warning()
            part('warning').hidden = !warning
            part('warning').textContent = warning
            if (!rows.length) empty(part('attachments'), '没有附件。从资源列表点击即可加入。')
            for (const node of part('resource-list').querySelectorAll('.resource-item'))
                node.setAttribute(
                    'aria-pressed',
                    String(editor.items.some((item) => `${item.type}:${item.id}` === node.dataset.resource)),
                )
            editor.renderCount()
        },
        add(resource) {
            const same = (item) => item.type === resource.type && item.id === resource.id
            if (!editor.items.some(same)) {
                if (state.mailLimits && editor.items.length >= state.mailLimits.attachments)
                    throw new Error(`附件不能超过 ${state.mailLimits.attachments} 种。`)
                const { type, id, name, categoryName, rarity } = resource
                editor.items.push({ type, id, name, categoryName, rarity, count: 1 })
                changed()
                editor.render()
            }
            // Choosing an attached resource again goes to its quantity instead of adding a duplicate.
            part('attachments').children[editor.items.findIndex(same)].querySelector('input').select()
        },
        async load(page = 1) {
            editor.page = page
            const current = ++version
            // Attachments restored before this point learn their limits and warnings below.
            const first = !limited || !state.resourceMeta
            if (!limited) {
                state.mailLimits ??= await api('mail-limits')
                limited = true
                for (const name of ['sender', 'title', 'content']) form[name].maxLength = state.mailLimits[name]
            }
            await loadResourceMeta()
            if (first) editor.render()
            if (current !== version) return
            const type = part('resource-types').value,
                query = part('resource-search').elements.query.value
            const list = part('resource-list')
            const result = await whileLoading(list, '正在读取当前版本资源…', () =>
                api(`resources?page=${page}&type=${type}&q=${encodeURIComponent(query)}`),
            )
            if (current !== version) return
            list.replaceChildren(
                ...result.items.map((resource) => {
                    const node = resourceButton(resource, () => editor.add(resource))
                    node.dataset.resource = `${resource.type}:${resource.id}`
                    node.setAttribute(
                        'aria-pressed',
                        String(editor.items.some((item) => item.type === resource.type && item.id === resource.id)),
                    )
                    return node
                }),
            )
            if (!result.items.length) empty(list, '没有匹配的资源，请调整类别或关键词。')
            paginate(part('resource-pages'), result, 30, editor.load)
        },
    }
    function attachmentRow(item) {
        const row = el('div', 'attachment'),
            copy = el('div'),
            input = el('input'),
            remove = button(
                '',
                () => {
                    editor.items = editor.items.filter((other) => other !== item)
                    changed()
                    editor.render()
                },
                'icon-remove',
            )
        row.dataset.rarity = item.rarity || ''
        const info = resourceTypeInfo(item.type)
        copy.append(
            el('strong', '', item.name),
            el('small', '', `${item.categoryName || kinds[item.type]} · ID ${item.id}`),
        )
        input.type = 'number'
        input.min = '1'
        input.max = String(info?.maximum ?? 2147483647)
        if (info?.warning) copy.append(el('span', 'tag', '可能影响任务'))
        input.step = '1'
        input.required = true
        input.value = String(item.count)
        input.setAttribute('aria-label', `${item.name} 的数量`)
        input.addEventListener('input', () => {
            item.count = Number(input.value)
            changed()
        })
        remove.setAttribute('aria-label', `移除 ${item.name}`)
        remove.append(svgIcon('ui-close', 'icon'))
        row.append(copy, input, remove)
        return row
    }
    part('form').addEventListener('input', (event) => {
        if (event.target.name) changed()
    })
    part('resource-search').addEventListener('submit', (event) => {
        event.preventDefault()
        editor.load().catch(showError)
    })
    part('resource-types').addEventListener('change', () => editor.load().catch(showError))
    liveSearch(part('resource-search').elements.query, () => editor.load())
    return editor
}
const daysText = (days) => (days ? `${days} 天，过期后无法领取附件` : '永久')
function checkMailText(content) {
    if (/\{[^]*?\}/.test(content)) throw new Error('正文不能包含成对的花括号 { }，客户端会隐藏其中的内容。')
}
const mailEditor = attachmentEditor('mail', mailChanged)
function mailToAll() {
    return $('#mail-form').elements.recipients.value === 'all'
}
function renderMailTarget() {
    const target = toGroup('#mail-form') ? `勾选的 ${groupText()}` : targetText()
    $('#mail-target').textContent = mailToAll()
        ? '发送给服务器上的全部玩家，在线玩家立即收到，其他人下次登录后收到。'
        : target
          ? `发送给 ${target}`
          : '尚未选择目标玩家。'
}
function mailLabel(input) {
    return `邮件「${input.title.trim() || '未填写标题'}」`
}
// Everything typed for a mail survives a reload; it stays after sending so the
// same text can go to another player.
let mailReady = false
function saveMail() {
    if (!mailReady) return
    const input = mailEditor.input(),
        attachments = mailEditor.items
    if (!input.title && !input.content && !attachments.length) sessionStorage.removeItem(MAIL_KEY)
    else
        sessionStorage.setItem(
            MAIL_KEY,
            JSON.stringify({ input, attachments, unsent: state.mailUnsent, all: mailToAll() }),
        )
}
function restoreMail() {
    if (mailReady) return
    mailReady = true
    const saved = JSON.parse(sessionStorage.getItem(MAIL_KEY) ?? 'null')
    if (!saved) return
    $('#mail-form').elements.recipients.value = saved.all ? 'all' : 'one'
    state.mailUnsent = saved.unsent
    mailEditor.fill(saved.input, saved.attachments)
}
function clearMail() {
    $('#mail-form').reset()
    $('#mail-form').elements.sender.value = '系统'
    $('#mail-error').textContent = ''
    mailEditor.items = []
    state.mailUnsent = false
    mailEditor.render()
    renderMailTarget()
}
function mailChanged() {
    state.mailUnsent = true
    $('#mail-error').textContent = ''
    mailEditor.renderCount()
}
// The code being added or edited; null while the list is shown.
let gift = null,
    giftPage = 1,
    giftSearchVersion = 0
const giftEditor = attachmentEditor('gift', () => {
    $('#gift-error').textContent = ''
    giftEditor.renderCount()
})
const giftStates = { active: '可兑换', pending: '未开始', expired: '已过期', disabled: '已停用', full: '名额已满' }
const giftPeriod = ({ startsAt, endsAt }) =>
    startsAt || endsAt
        ? `${startsAt ? dateText(startsAt) : '即日起'} 至 ${endsAt ? dateText(endsAt) : '长期'}`
        : '长期有效'
const giftLevel = ({ minimumLevel }) => (minimumLevel ? `${minimumLevel} 级以上` : '不限等级')
const giftLimit = ({ maxRedemptions }) =>
    maxRedemptions ? `全服共 ${maxRedemptions.toLocaleString('zh-CN')} 次` : '不限'
// Zero stands for an empty time field.
const readTimes = ({ startsAt, endsAt }) => {
    const read = (input) => (input.value ? readLocalTime(input) : 0)
    return { startsAt: read(startsAt), endsAt: read(endsAt) }
}
function fillTimes(form, input) {
    for (const name of ['startsAt', 'endsAt'])
        if (input[name]) setLocalTime(form[name], input[name])
        else form[name].value = ''
}
function giftInput() {
    const form = $('#gift-form').elements
    return {
        code: form.code.value.trim(),
        ...readTimes(form),
        minimumLevel: Number(form.minimumLevel.value),
        maxRedemptions: Number(form.maxRedemptions.value),
        ...giftEditor.input(),
    }
}
function giftChanged() {
    return !!gift && JSON.stringify(giftInput()) !== gift.saved
}
function giftLabel(code) {
    return `兑换码「${code || '未填写'}」`
}
// `row` is the listed code being edited, or null for a new one.
function openGift(row, input = row, items = row?.attachments ?? []) {
    const form = $('#gift-form').elements
    $('#gift-form').reset()
    $('#gift-error').textContent = ''
    input ??= { code: '', sender: '系统', title: '', content: '', days: 0, startsAt: 0, endsAt: 0, minimumLevel: 0 }
    form.code.value = input.code
    form.code.readOnly = !!row
    form.minimumLevel.value = String(input.minimumLevel)
    form.maxRedemptions.value = String(input.maxRedemptions ?? 0)
    fillTimes(form, input)
    // Another length than the listed ones must not turn into "permanent".
    if (![...form.days.options].some((option) => option.value === String(input.days)))
        form.days.add(new Option(`${input.days} 天`, String(input.days)))
    giftEditor.fill(
        input,
        items.map((item) => ({ ...item })),
    )
    $('#gift-heading').textContent = row ? '修改兑换码' : '新增兑换码'
    $('#gift-note').textContent = row
        ? '修改只影响之后兑换的玩家；兑换过的玩家不能再次兑换。'
        : '保存后立即可用，每个账号限兑换一次。'
    gift = { row: row && { id: row.id, revision: row.revision, code: row.code }, saved: '' }
    gift.saved = JSON.stringify(giftInput())
    renderGiftView()
}
function closeGift() {
    gift = null
    $('#gift-form').reset()
    giftEditor.items = []
    renderGiftView()
}
function renderGiftView() {
    $('#gift-overview').hidden = !!gift
    $('#gift-workspace').hidden = !gift
}
async function loadGiftPage() {
    if (gift) await giftEditor.load(giftEditor.page)
    else await loadGifts(giftPage)
}
// An open editor survives a reload together with the values it started from.
let giftReady = false
function saveGift() {
    if (!giftReady) return
    if (!gift) sessionStorage.removeItem(GIFT_KEY)
    else
        sessionStorage.setItem(
            GIFT_KEY,
            JSON.stringify({ ...gift, input: giftInput(), items: giftEditor.items, unsaved: giftChanged() }),
        )
}
function restoreGift() {
    if (giftReady) return
    giftReady = true
    const stored = JSON.parse(sessionStorage.getItem(GIFT_KEY) ?? 'null')
    if (!stored) return
    openGift(stored.row, stored.input, stored.items)
    gift.saved = stored.saved
}
function giftRow(row) {
    const node = el('article', 'gift-row'),
        copy = el('div', 'gift-copy'),
        head = el('div', 'gift-head'),
        actions = el('div', 'gift-actions')
    const shown = row.attachments.slice(0, 4).map((item) => `${item.name} × ${item.count.toLocaleString('zh-CN')}`)
    head.append(
        el('strong', '', row.code),
        el('span', `badge${{ pending: ' task-active', active: '' }[row.status] ?? ' offline'}`, giftStates[row.status]),
    )
    copy.append(
        head,
        el(
            'p',
            '',
            shown.join('、') + (row.attachments.length > shown.length ? ` 等 ${row.attachments.length} 种` : ''),
        ),
        el(
            'small',
            '',
            `已兑换 ${row.redeemed.toLocaleString('zh-CN')} 次${row.maxRedemptions ? `，${giftLimit(row)}` : ''}`,
        ),
        el('small', '', `${giftPeriod(row)} · ${giftLevel(row)} · 邮件「${row.title}」`),
    )
    actions.append(
        button('修改', () => {
            openGift(row)
            return giftEditor.load()
        }),
        button(row.enabled ? '停用' : '启用', () => previewGiftSwitch(row), row.enabled ? 'danger' : 'secondary'),
    )
    node.append(copy, actions)
    return node
}
async function loadGifts(page = 1) {
    giftPage = page
    const version = ++giftSearchVersion,
        query = $('#gift-search').elements.query.value
    const result = await whileLoading($('#gift-list'), '正在读取兑换码…', () =>
        api(`gift-codes?page=${page}&q=${encodeURIComponent(query)}`),
    )
    if (version !== giftSearchVersion) return
    $('#gift-form').elements.minimumLevel.max = String(result.maxLevel)
    $('#gift-list').replaceChildren(...result.items.map(giftRow))
    if (!result.items.length)
        empty($('#gift-list'), query ? '没有匹配的兑换码。' : '还没有兑换码。点击“新增兑换码”开始添加。')
    paginate($('#gift-pages'), result, 20, loadGifts)
}
function previewGiftSwitch(row) {
    state.draft = {
        path: 'gift-code',
        id: row.id,
        revision: row.revision,
        enabled: !row.enabled,
        requestId: requestId(),
    }
    previewRows([
        ['操作', row.enabled ? '停用兑换码' : '启用兑换码'],
        ['兑换码', row.code],
        [
            '生效方式',
            row.enabled
                ? '立即生效，之后兑换会提示“兑换码已失效”；已发出的奖励邮件不受影响'
                : '立即生效，仍受开始、结束时间和等级限制',
        ],
    ])
    openSimplePreview(false)
}
function previewGift() {
    const input = giftInput()
    if (!input.attachments.length) throw new Error('请至少添加一种奖励。')
    checkMailText(input.content)
    if (input.endsAt && input.endsAt <= input.startsAt) throw new Error('结束时间必须晚于开始时间。')
    const ended = input.endsAt && input.endsAt <= Date.now() / 1000
    if (ended && !gift.row) throw new Error('结束时间必须晚于现在。')
    const { id, revision } = gift.row ?? {}
    state.draft = { path: 'gift-code', id, revision, giftCode: input, requestId: requestId() }
    const warning = giftEditor.warning()
    previewRows([
        ['操作', gift.row ? '修改兑换码' : '新增兑换码'],
        ['兑换码', input.code],
        ['兑换时间', giftPeriod(input)],
        ['等级要求', giftLevel(input)],
        ['总次数上限', giftLimit(input)],
        ['邮件标题', input.title],
        ['发件人', input.sender],
        ['邮件有效期', daysText(input.days)],
        ['正文', input.content || '（无）'],
        ...giftEditor.previewRows('奖励'),
        ...(ended ? [['提醒', '结束时间已过，保存后不能再兑换', 'warning']] : []),
        ...(warning ? [['提醒', warning, 'warning']] : []),
        ['生效方式', gift.row ? '立即保存，只影响之后兑换的玩家' : '立即保存，每个账号限兑换一次'],
    ])
    openSimplePreview(!!warning)
    if (warning) $('#risk-label').textContent = '确认兑换码奖励的影响'
}
const LONG_BAN_END = 4102415999
// The game's own prompt cannot show anything later (uint32 seconds).
const LATEST_SHOWN_END = 0xffffffff
const dateText = (seconds) => new Date(seconds * 1000).toLocaleString('zh-CN')
// A datetime-local field has no time zone: its number is the local time read as UTC.
// Numbers also cover years beyond 9999, which its text form does not parse back.
function setLocalTime(input, seconds) {
    const date = new Date(seconds * 1000)
    input.valueAsNumber = date - date.getTimezoneOffset() * 60000
}
function readLocalTime(input) {
    const date = new Date(input.valueAsNumber),
        local = new Date(2000, 0, 1, date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds())
    return Math.floor(local.setFullYear(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 1000)
}
function renderBanLength() {
    const { hours, until } = $('#ban-form').elements,
        custom = hours.value === 'custom'
    $('#ban-until').hidden = !custom
    until.required = custom
    until.disabled = !custom
    if (custom && !until.value) setLocalTime(until, state.player.ban?.until ?? Math.floor(Date.now() / 1000) + 86400)
}
function closeBanForm() {
    $('#ban-form').hidden = true
    $('#ban-form').reset()
    renderBanLength()
}
function renderBan(player) {
    // An open form belongs to the player it was opened for.
    if (Number($('#ban-form').dataset.player) !== player.id) closeBanForm()
    const { ban } = player
    $('#ban-status').hidden = !ban
    $('#ban-status').textContent = ban ? `账号已封禁，结束时间：${dateText(ban.until)}\n理由：${ban.reason}` : ''
    $('#ban-open').textContent = ban ? '修改封禁' : '封禁账号'
    $('#unban').hidden = !ban
    $('#kick').hidden = !player.online
}
function renderMaintenanceLength() {
    const { duration, until } = $('#maintenance-form').elements,
        custom = duration.value === 'custom'
    $('#maintenance-until').hidden = !custom
    until.required = custom
    until.disabled = !custom
    if (custom && !until.value) setLocalTime(until, Math.floor(Date.now() / 1000) + 3600)
}
function renderMaintenance(maintenance) {
    $('#maintenance-card').classList.toggle('active', !!maintenance)
    $('#maintenance-status').textContent = maintenance
        ? `维护中，玩家无法登录。${maintenance.until ? `自动结束时间：${dateText(maintenance.until)}` : '需要手动结束。'}`
        : '开始后所有玩家会立即下线，并暂停登录，直到维护结束。'
    $('#maintenance-start').textContent = maintenance ? '修改结束时间' : '开始维护'
    $('#maintenance-start').className = maintenance ? 'secondary' : 'danger'
    $('#maintenance-end').hidden = !maintenance
}
async function previewMaintenance(enabled) {
    const { duration, until } = $('#maintenance-form').elements
    // The number of players online is shown as it is now.
    const summary = await api('overview')
    renderMaintenance(summary.maintenance)
    if (!enabled && !summary.maintenance) throw new Error('维护已经结束。')
    const end = { manual: () => ({}), custom: () => ({ until: readLocalTime(until) }) }[duration.value]?.() ?? {
        minutes: Number(duration.value),
    }
    if (enabled && end.until !== undefined && !(end.until > Date.now() / 1000))
        throw new Error('结束时间必须晚于现在。')
    const starting = enabled && !summary.maintenance
    state.draft = {
        path: 'maintenance',
        maintenance: enabled ? { enabled, ...end } : { enabled },
        requestId: requestId(),
    }
    previewRows([
        ['操作', enabled ? (starting ? '开始维护' : '修改维护结束时间') : '结束维护'],
        ...(enabled ? [['自动结束', end.until ? dateText(end.until) : duration.selectedOptions[0].textContent]] : []),
        ...(starting
            ? [['提醒', `${summary.online} 位在线玩家会立即下线，进行中的战斗和副本会中断；其他进度会保存`, 'warning']]
            : []),
        [
            '生效方式',
            enabled
                ? '玩家登录时会看到“服务器正在维护中”；重启服务端后维护仍然有效，GM 面板不受影响'
                : '立即生效，玩家可以重新登录',
        ],
    ])
    openSimplePreview(starting)
    if (starting) $('#risk-label').textContent = '确认让所有玩家下线并暂停登录'
}
function previewKick() {
    const { id, name } = state.player
    state.draft = { path: 'kick', playerId: id, requestId: requestId() }
    previewRows([
        ['目标玩家', `${name || '未命名玩家'} · UID ${id}`],
        ['操作', '踢下线'],
        ['生效方式', '立即断开并显示提示，进度会保存，玩家可以马上重新登录'],
    ])
    openSimplePreview(false)
}
async function previewBan(ban) {
    const { id } = state.player
    state.player = await api(`players/${id}`)
    renderPlayer()
    const { name, online, ban: current } = state.player
    state.draft = { playerId: id, requestId: requestId(), ban }
    previewRows([
        ['目标玩家', `${name || '未命名玩家'} · UID ${id}`],
        ['操作', ban.banned ? (current ? '修改封禁' : '封禁账号') : '解除封禁'],
        ...(ban.banned
            ? [
                  ban.until
                      ? ['到期时间', dateText(ban.until)]
                      : ['封禁时长', $('#ban-form').elements.hours.selectedOptions[0].textContent],
                  ...(ban.until > LATEST_SHOWN_END
                      ? [
                            [
                                '提醒',
                                `封禁按所选时间到期，但游戏内的提示最晚只能显示 ${dateText(LATEST_SHOWN_END)}`,
                                'warning',
                            ],
                        ]
                      : []),
                  ['封禁理由', ban.reason],
                  [
                      '生效方式',
                      online ? '立即踢下线并显示封号提示，封禁期间无法登录' : '下次登录时显示封号提示，无法进入游戏',
                      'warning',
                  ],
              ]
            : [['生效方式', '立即生效，玩家可以重新登录']]),
    ])
    openSimplePreview(ban.banned)
    if (ban.banned) $('#risk-label').textContent = '确认封禁这名玩家'
}
async function previewMail() {
    $('#mail-error').textContent = ''
    const mail = mailEditor.input()
    if (!mail.content.trim() && !mail.attachments.length) throw new Error('正文和附件不能同时为空。')
    checkMailText(mail.content)
    const all = mailToAll(),
        group = toGroup('#mail-form')
    if (!all && !group && !state.player) {
        await openPicker('请先选择目标玩家。')
        return
    }
    let target
    if (all) {
        const { players, online } = await api('overview')
        if (!players) throw new Error('服务器上还没有玩家。')
        target = `全部玩家（共 ${players} 位，${online} 位在线）`
        state.draft = { mailRequest: 'mail-all', mail, requestId: requestId() }
    } else if (group) {
        target = `勾选的 ${groupText()}`
        state.draft = {
            mailRequest: 'mail-all',
            playerIds: [...state.group.keys()],
            mail,
            requestId: requestId(),
        }
    } else {
        state.player = await api(`players/${state.player.id}`)
        renderPlayer()
        target = `${state.player.name || '未命名玩家'} · UID ${state.player.id}`
        state.draft = {
            mailRequest: 'mail',
            playerId: state.player.id,
            expectedOnline: state.player.online,
            mail,
            requestId: requestId(),
        }
    }
    previewRows([
        ['目标玩家', target, all || group ? 'warning' : ''],
        ['操作', '发送自定义邮件'],
        ['标题', mail.title],
        ['发件人', mail.sender],
        ['有效期', daysText(mail.days)],
        ['正文', mail.content || '（无）'],
        ...mailEditor.previewRows('附件'),
        ...(mailEditor.warning() ? [['提醒', mailEditor.warning(), 'warning']] : []),
        [
            '生效方式',
            all || group
                ? '在线玩家立即收到，其他人下次登录后收到；发出后无法撤回'
                : state.player.online
                  ? '立即送达在线玩家的邮箱'
                  : '下次登录后在邮箱中显示',
        ],
    ])
    openSimplePreview(all || group || !!mailEditor.warning())
    if (group) $('#risk-label').textContent = '确认向所选玩家发送这封邮件及其附件'
    if (all) $('#risk-label').textContent = '确认向全部玩家发送这封邮件及其附件'
}
// The activity or pool being edited, with the values it started from.
let opening = null,
    openingRows = [],
    openingVersion = 0
const openingStates = { active: '开放中', pending: '未开始', expired: '已结束', disabled: '已关闭' }
const openingKind = () => $('#opening-search').elements.kind.value
const openingNames = { activity: '活动', gacha: '卡池' }
const openingLabel = (row) => `${openingNames[row.kind]}「${row.name}」（ID ${row.id}）`
const timeOr = (seconds, text) => (seconds ? dateText(seconds) : text)
// The times in force once `input` is saved.
const openingTimes = (row, input) => ({
    start: input.startsAt || row.defaults.start,
    end: input.endsAt || row.defaults.end,
})
function openingPeriod(row, input = row) {
    if (row.permanent) return '永久开放'
    const { start, end } = openingTimes(row, input)
    return `${timeOr(start, '不限')} 至 ${timeOr(end, '不限')}`
}
function openingInput() {
    const form = $('#opening-form').elements
    return { enabled: form.enabled.checked, ...readTimes(form) }
}
function openingChanged() {
    return !!opening && JSON.stringify(openingInput()) !== opening.saved
}
function selectOpening(row, input = row) {
    opening = row && { row, saved: '' }
    $('#opening-form').hidden = !row
    $('#opening-empty').hidden = !!row
    $('#opening-error').textContent = ''
    if (row) {
        const form = $('#opening-form').elements
        form.enabled.checked = input.enabled
        fillTimes(form, input)
        opening.saved = JSON.stringify({ enabled: row.enabled, startsAt: row.startsAt, endsAt: row.endsAt })
        $('#opening-title').textContent = row.name
        $('#opening-meta').textContent = `${openingNames[row.kind]} · ID ${row.id}`
        $('#opening-start').textContent = `自动开启时间（留空为${timeOr(row.defaults.start, '不限')}）`
        $('#opening-end').textContent = `自动关闭时间（留空为${timeOr(row.defaults.end, '不限')}）`
        for (const name of ['startsAt', 'endsAt']) form[name].closest('label').hidden = row.permanent
        $('#opening-note').textContent = [
            row.permanent && `这是永久开放的${openingNames[row.kind]}，只能开启或关闭，不能设置时间。`,
            row.kind === 'activity'
                ? '开启后，玩家仍需满足活动自己的解锁条件。'
                : '关闭卡池不影响玩家的保底次数和抽卡记录。',
            `${row.permanent ? '' : '时间按本机时区填写，'}对所有玩家生效。`,
        ]
            .filter(Boolean)
            .join('')
        $('#opening-reset').disabled = !row.custom
        $('#activity-reset').hidden = !row.resettable
    }
    for (const node of document.querySelectorAll('#opening-list .gift-row'))
        node.setAttribute('aria-current', String(node.dataset.key === `${row?.kind}:${row?.id}`))
}
let openingReady = false
function saveOpening() {
    if (!openingReady) return
    if (!openingChanged()) sessionStorage.removeItem(OPENING_KEY)
    else sessionStorage.setItem(OPENING_KEY, JSON.stringify({ row: opening.row, input: openingInput() }))
}
function restoreOpening() {
    if (openingReady) return
    openingReady = true
    const stored = JSON.parse(sessionStorage.getItem(OPENING_KEY) ?? 'null')
    if (!stored) return
    $('#opening-search').elements.kind.value = stored.row.kind
    selectOpening(stored.row, stored.input)
}
function openingRow(row) {
    const node = el('article', 'gift-row'),
        copy = el('div', 'gift-copy'),
        head = el('div', 'gift-head'),
        actions = el('div', 'gift-actions')
    node.dataset.key = `${row.kind}:${row.id}`
    head.append(
        el('strong', '', row.name),
        el(
            'span',
            `badge${{ active: '', pending: ' task-active' }[row.status] ?? ' offline'}`,
            openingStates[row.status],
        ),
    )
    copy.append(
        head,
        el('small', '', `ID ${row.id} · ${row.custom ? '已自定义' : '默认设置'}`),
        el('small', '', openingPeriod(row)),
    )
    actions.append(
        button('设置', async () => {
            if (await confirmDiscard('切换', ['opening'])) selectOpening(row)
        }),
        button(
            row.enabled ? '关闭' : '开启',
            async () => {
                const editing = opening?.row.kind === row.kind && opening.row.id === row.id
                if (editing && !(await confirmDiscard('保存', ['opening']))) return
                previewOpening(row, { enabled: !row.enabled, startsAt: row.startsAt, endsAt: row.endsAt })
            },
            row.enabled ? 'danger' : 'secondary',
        ),
    )
    node.append(copy, actions)
    return node
}
function renderOpenings() {
    const query = $('#opening-search').elements.query.value.trim().toLocaleLowerCase(),
        rows = openingRows.filter((row) => `${row.name} ${row.id}`.toLocaleLowerCase().includes(query))
    $('#opening-list').replaceChildren(...rows.map(openingRow))
    if (!rows.length) empty($('#opening-list'), '没有匹配的活动或卡池。')
    for (const node of document.querySelectorAll('#opening-list .gift-row'))
        node.setAttribute(
            'aria-current',
            String(!!opening && node.dataset.key === `${opening.row.kind}:${opening.row.id}`),
        )
}
async function loadOpenings() {
    const version = ++openingVersion
    const { items } = await whileLoading($('#opening-list'), '正在读取开放设置…', () =>
        api(`openings?kind=${openingKind()}`),
    )
    if (version !== openingVersion) return
    openingRows = items
    renderOpenings()
    // An untouched form follows the server; edits wait for the user.
    const current = opening && items.find((row) => row.kind === opening.row.kind && row.id === opening.row.id)
    if (current && !openingChanged()) selectOpening(current)
}
// `input` null returns to the default.
function previewOpening(row, input) {
    const now = Date.now() / 1000,
        after = input ?? { enabled: row.defaults.enabled, startsAt: 0, endsAt: 0 },
        { start, end } = openingTimes(row, after),
        open = after.enabled && start <= now && (!end || end >= now)
    if (after.startsAt && after.endsAt && after.endsAt <= after.startsAt)
        throw new Error('自动关闭时间必须晚于自动开启时间。')
    const others = openingRows.filter((other) => other.kind === 'gacha' && other.id !== row.id)
    const warnings = [
        after.enabled && end && end < now && '自动关闭时间已过，保存后立即关闭',
        row.kind === 'activity' &&
            row.status === 'active' &&
            !open &&
            '进行中的玩法会立即无法继续，也不能领取奖励；进度会保留，重新开启后可继续',
        row.kind === 'activity' &&
            start !== openingTimes(row, row).start &&
            '修改自动开启时间会开始新的一期：累计登录天数和通关次数重新计算，按天解锁的内容从新时间算起；已领取的奖励不能再领',
        row.kind === 'gacha' &&
            row.status === 'active' &&
            !open &&
            !others.some((other) => other.status === 'active') &&
            '保存后没有开放中的卡池，玩家打开抽卡页可能显示异常',
    ].filter(Boolean)
    state.draft = {
        path: 'opening',
        kind: row.kind,
        id: row.id,
        revision: row.revision,
        opening: input,
        requestId: requestId(),
    }
    previewRows([
        ['操作', input ? '修改开放设置' : '恢复默认设置'],
        [openingNames[row.kind], `${row.name} · ID ${row.id}`],
        ['状态', after.enabled ? '开启' : '关闭'],
        ['开放时间', openingPeriod(row, after)],
        ...warnings.map((text) => ['提醒', text, 'warning']),
        ['生效方式', `立即保存，对所有玩家生效；在线玩家自动刷新${row.permanent ? '' : '，到时间自动开关'}`],
    ])
    openSimplePreview(warnings.length > 0)
    if (warnings.length) $('#risk-label').textContent = '确认开放设置的影响'
}
function previewActivityReset(row) {
    state.draft = { path: 'activity-reset-all', id: row.id, requestId: requestId() }
    previewRows([
        ['操作', '重置全服进度'],
        ['活动', `${row.name} · ID ${row.id}`],
        ['影响', '清空所有玩家在此活动中的进度和领奖记录，奖励可以重新领取；已发出的奖励不收回'],
        ['提醒', '无法撤销。正在副本、组队或战斗中的玩家会跳过，并在结果里列出；建议先开启维护模式', 'warning'],
        ['生效方式', '逐个玩家立即保存，在线玩家自动刷新'],
    ])
    openSimplePreview(true)
    $('#risk-label').textContent = '确认重置全部玩家的这个活动'
}
function requestId() {
    if (globalThis.crypto?.randomUUID) return crypto.randomUUID()
    // getRandomValues is available on LAN HTTP even where randomUUID is not.
    return [...crypto.getRandomValues(new Uint8Array(24))].map((n) => n.toString(16).padStart(2, '0')).join('')
}
async function preview(command, args, label, warning) {
    if (!state.player) {
        await openPicker('请先选择目标玩家。')
        return
    }
    state.player = await api(`players/${state.player.id}`)
    renderPlayer()
    const normalized = command.toLowerCase().replace(/^\//, '')
    const definition = state.commands.find((item) => item.name === normalized || item.aliases.includes(normalized))
    if (!definition) throw new Error('不支持的 GM 命令，请从快捷操作中选择。')
    if (definition.name === 'give') await loadResourceMeta()
    const info = definition.name === 'give' ? resourceTypeInfo(Number(args[0])) : null
    if (!state.player.online && (!definition.offline || (definition.name === 'give' && !info)))
        throw new Error('该操作要求玩家在线。离线仅支持资源列表中的类型。')
    state.draft = {
        playerId: state.player.id,
        expectedOnline: state.player.online,
        command: definition.name,
        args,
        requestId: requestId(),
    }
    const rows = [
        ['目标玩家', `${state.player.name || '未命名玩家'} · UID ${state.player.id}`],
        ['操作', label || definition.label],
        ['命令', `/${definition.name} ${args.join(' ')}`.trim()],
        ['生效方式', state.player.online ? '立即保存，向在线客户端推送更新' : '立即保存，下次登录同步'],
    ]
    warning ||= info?.warning
    if (warning) rows.push(['提醒', warning, 'warning'])
    previewRows(rows)
    openSimplePreview(definition.confirm || !!warning)
}
function openSimplePreview(confirm) {
    state.rollbackBackup = null
    $('#download-rollback').hidden = true
    $('#risk-check').disabled = false
    $('#risk-label').textContent = '确认目标玩家与操作影响'
    $('#execute-button').disabled = false
    $('#risk-row').hidden = !confirm
    $('#risk-check').checked = false
    $('#risk-check').required = confirm
    $('#execute-error').textContent = ''
    $('#execute-button').textContent = '确认执行'
    showPreviewDialog()
}
const syncLabels = {
    done: '已生效',
    enqueued: '已发送至在线玩家',
    'next-login': '下次登录同步',
    failed: '已保存，同步失败；请重新登录，勿重复发放',
    pending: '已保存，同步状态待确认；可重新登录',
    unknown: '已保存，同步状态未知；可重新登录',
    none: '未执行',
}
async function execute(event) {
    event.preventDefault()
    if (state.busy || previewClosing || !state.draft) return
    state.busy = true
    $('#execute-button').disabled = $('#cancel-preview').disabled = true
    if (state.draft.mailRequest === 'mail-all') $('#execute-button').textContent = '正在发送…'
    $('#execute-error').textContent = ''
    try {
        const account = state.draft.account
        const asset = state.assetSelection,
            task = state.taskSelection
        const mail = state.draft.mailRequest,
            giftSaved = state.draft.path === 'gift-code',
            serverWide = ['maintenance', 'activity-reset-all', 'give-many', 'kick-many'].includes(state.draft.path),
            openingSaved = state.draft.path === 'opening' && `${state.draft.kind}:${state.draft.id}`,
            giftEdited = !!state.draft.giftCode
        const result = await api(
            account
                ? `players/${state.draft.playerId}/account-commit`
                : state.draft.ban
                  ? 'ban'
                  : mail || state.draft.path || 'execute',
            state.draft,
        )
        await closePreviewDialog()
        if (mail === 'mail-all' || giftSaved || openingSaved || serverWide)
            notice(`${result.repeated ? '已查询到原请求结果\n' : ''}${result.message}`, result.failed > 0)
        else
            notice(
                `${result.repeated ? '已查询到原请求结果' : '操作已保存'} · UID ${result.playerId}\n${result.message}\n${syncLabels[result.sync] || result.sync}`,
                ['failed', 'pending', 'unknown'].includes(result.sync),
            )
        const banned = !!state.draft.ban,
            kicked = ['kick', 'kick-many'].includes(state.draft.path)
        if (banned) closeBanForm()
        state.draft = null
        if (mail) {
            state.mailUnsent = false
            // The next mail must not go to everyone just because the last one did.
            $('#mail-form').elements.recipients.value = 'one'
            renderMailTarget()
        }
        if (giftEdited) closeGift()
        // The list below refills this form from the server; an edit of another entry stays.
        if (openingSaved && openingSaved === `${opening?.row.kind}:${opening?.row.id}`)
            opening.saved = JSON.stringify(openingInput())
        if (account) {
            state.accountProfile = null
            $('#account-editor').hidden = true
            $('#account-editor').reset()
            clearBulk()
            resetAssetEditor()
            resetTaskEditor()
        }
        await refresh()
        if (giftSaved && state.page === 'gifts') await loadGiftPage()
        if (openingSaved && state.page === 'openings') await loadOpenings()
        if ((banned || kicked) && state.page === 'players') await loadPlayers(state.playerPage)
        if (account && state.page === 'saves') {
            await loadSaves()
            // Reopen the edited entry so several changes can be made in a row.
            const row = [...document.querySelectorAll('.asset-row')].find(
                (node) => node.dataset.key === asset?.item.key,
            )
            if (row && asset.id === state.player?.id)
                await loadAsset(asset.id, asset.kind, asset.item.key).catch(assetError)
        }
        if (account && state.page === 'tasks') {
            await loadTasks(state.taskPage)
            if (task && task.id === state.player?.id) await loadTask(task.id, task.item.id)
        }
        if (state.page === 'records') await loadRecords()
    } catch (error) {
        $('#execute-error').textContent = error.message
        // A transport failure leaves the exact same request intact for safe retry.
        $('#execute-button').textContent = error.status ? '重新查询本次结果' : '查询／重试同一请求'
        if (error.status === 409) $('#execute-error').textContent += '\n请取消本次预览，刷新后重新发起。'
    } finally {
        state.busy = false
        $('#execute-button').disabled = $('#cancel-preview').disabled = false
    }
}
const recordLabels = {
    'account-edit': '修改玩家资料',
    'account-restore': '恢复个人存档',
    'account-copy': '复制存档',
    'account-import': '导入官服抓包',
    'account-asset': '修改存档资产',
    'account-task': '修改任务流程',
    ban: '封禁账号',
    unban: '解除封禁',
    kick: '踢下线',
    'kick-many': '批量踢下线',
    'give-many': '批量发放资源',
    'mail-many': '批量发送邮件',
    'maintenance-start': '开始维护',
    'maintenance-edit': '修改维护结束时间',
    'maintenance-end': '结束维护',
    mail: '发送自定义邮件',
    'mail-all': '发送全员邮件',
    'activity-reset-all': '重置全服活动进度',
    'gift-code-add': '新增兑换码',
    'gift-code-edit': '修改兑换码',
    'gift-code-enable': '启用兑换码',
    'gift-code-disable': '停用兑换码',
    'opening-set': '修改活动或卡池开放设置',
    'opening-reset': '恢复活动或卡池默认设置',
}
function recordRow(record) {
    const row = el('article', 'record'),
        head = el('div', 'record-head'),
        account = recordLabels[record.command],
        { persisted, sync, message, failed } = record.result,
        // None of these names one player.
        scope = { all: '全部玩家', server: '全服', many: `${record.result.total} 位玩家` }[record.mode]
    const trouble = !persisted || failed > 0 || ['failed', 'pending', 'unknown'].includes(sync)
    head.append(
        el(
            'strong',
            '',
            account || state.commands.find((item) => item.name === record.command)?.label || record.command,
        ),
        el('span', `badge${trouble ? ' warning' : ''}`, !persisted ? '未提交' : failed ? '部分送达' : '已保存'),
        el(
            'small',
            'record-meta',
            `${scope ?? `UID ${record.player_id} · ${record.mode === 'online' ? '在线' : '离线'}`} · ${new Date(record.created_at).toLocaleString('zh-CN')}`,
        ),
    )
    row.append(head)
    const args = record.args.join(' ')
    if (!account) row.append(el('code', '', `/${record.command} ${args}`.trim()))
    row.append(
        el('p', 'record-message', scope ? message : `${message}\n${syncLabels[sync] || sync}`),
        el('small', 'record-id', `请求 ${record.request_id}`),
    )
    if (account && args) {
        const details = el('details', 'record-args')
        details.append(el('summary', '', '查看参数'), el('code', '', args))
        row.append(details)
    }
    return row
}
async function loadRecords(page = 1) {
    state.recordPage = page
    const result = await whileLoading($('#record-list'), '正在读取操作记录…', () => api(`operations?page=${page}`))
    $('#record-list').replaceChildren(...result.items.map(recordRow))
    if (!result.items.length) empty($('#record-list'), '还没有操作记录。每次执行的结果都会保存在这里。')
    paginate($('#record-pages'), result, 20, loadRecords)
}
async function enterWorkspace(csrf) {
    state.csrf = csrf
    $('#login-screen').hidden = true
    $('#login-notice').hidden = true
    $('#workspace').hidden = false
    state.commands = (await api('commands')).items
    renderCommandList()
    if (!state.command) selectCommand(state.commands[0]?.name)
    renderTerminalHint()
    const remembered = Number(sessionStorage.getItem(PLAYER_KEY))
    if (remembered)
        try {
            state.player = await api(`players/${remembered}`)
        } catch (error) {
            if (error.status === 401) throw error
            if (error.status === 404) {
                sessionStorage.removeItem(PLAYER_KEY)
                state.player = null
            }
        }
    for (const id of ['#account-error', '#asset-error', '#task-error']) $(id).textContent = ''
    restoreMail()
    restoreGift()
    restoreOpening()
    renderPlayer()
    const draft = draftReady ? null : storedDraft()
    let report = null
    if (draft && state.player?.id === draft.playerId)
        try {
            const skipped = await restoreDraft(draft),
                kept = unsavedChanges()
            report = [
                [
                    kept.length ? `已恢复刷新前未保存的修改：\n${kept.join('\n')}` : '',
                    skipped.length ? `以下内容在此期间已变化，没有恢复：\n${skipped.join('\n')}` : '',
                ]
                    .filter(Boolean)
                    .join('\n'),
                skipped.length > 0,
            ]
            draftReady = true
        } catch (error) {
            // Signed out again: the draft stays and is restored after the next login.
            if (!state.csrf) throw error
            report = [`未保存的修改暂时没有恢复，刷新网页可重试。\n${error.message}`, true]
        }
    // Without the player (for example after a network error) keep the draft for the next load.
    else if (!draft || state.player || !sessionStorage.getItem(PLAYER_KEY)) {
        draftReady = true
        if (draft) report = [`玩家 UID ${draft.playerId} 已不存在，没有恢复：\n${draft.labels.join('\n')}`, true]
    }
    await navigate(location.hash.slice(1) || 'overview')
    await refresh()
    if (report) notice(...report)
}
$('#login-form').addEventListener('submit', async (event) => {
    event.preventDefault()
    const submit = $('#login-form button')
    submit.disabled = true
    $('#login-error').textContent = ''
    try {
        const result = await api('login', { key: $('#admin-key').value })
        $('#admin-key').value = ''
        await enterWorkspace(result.csrf)
    } catch (error) {
        $('#login-error').textContent = error.message
    } finally {
        submit.disabled = false
    }
})
$('#logout').addEventListener('click', async () => {
    if (!(await confirmDiscard('退出登录', allEditors))) return
    try {
        await api('logout', {})
        loggedOut()
    } catch (error) {
        // Already signed out on the server; the user has agreed to leave.
        if (error.status === 401) loggedOut()
        else showError(error)
    }
})
for (const node of document.querySelectorAll('[data-page], [data-go]'))
    node.addEventListener('click', () => navigate(node.dataset.page || node.dataset.go).catch(showError))
$('#target-button').addEventListener('click', () => {
    if ($('#player-picker').hidden) openPicker().catch(showError)
    else closePicker()
})
$('#overview-player').addEventListener('click', () => openPicker().catch(showError))
liveSearch($('#picker-query'), loadPicker)
$('#picker-list').addEventListener('scroll', () => continuePicker().catch(showError))
document.addEventListener('pointerdown', (event) => {
    if (!$('#target').contains(event.target)) closePicker()
})
$('#target').addEventListener('focusout', (event) => {
    if (event.relatedTarget && !$('#target').contains(event.relatedTarget)) closePicker()
})
$('#target').addEventListener('keydown', (event) => {
    if ($('#player-picker').hidden || event.isComposing) return
    if (event.key === 'Escape') {
        closePicker()
        $('#target-button').focus()
        return
    }
    const step =
        { ArrowDown: 1, ArrowUp: -1 }[event.key] ??
        (event.key === 'Enter' && event.target === $('#picker-query') ? 1 : 0)
    if (!step) return
    const stops = [$('#picker-query'), ...document.querySelectorAll('#picker-list .player-row')]
    event.preventDefault()
    stops[Math.max(0, Math.min(stops.length - 1, stops.indexOf(document.activeElement) + step))].focus()
})
$('#notice-close').addEventListener('click', dismissNotice)
$('#menu').addEventListener('click', () => {
    setNavigation(!$('#sidebar').classList.contains('open'))
    if (mobileNavigation.matches) $('#close-menu').focus()
})
$('#close-menu').addEventListener('click', () => {
    setNavigation()
    $('#menu').focus()
})
document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && $('#sidebar').classList.contains('open')) {
        setNavigation()
        $('#menu').focus()
    }
})
$('#player-search').addEventListener('submit', (event) => {
    event.preventDefault()
    loadPlayers().catch(showError)
})
liveSearch($('#player-search').elements.query, () => loadPlayers())
$('#edit-player').addEventListener('click', async () => {
    if (await confirmDiscard('重新读取', ['account'])) await readAccountProfile()
})
for (const kind of ['account', 'asset']) {
    $(`#${kind}-revert`).addEventListener('click', () => revertChanges(kind))
    for (const type of ['input', 'change']) $(`#${kind}-editor`).addEventListener(type, renderChanges)
}
$('#account-editor').elements.level.addEventListener('change', () => {
    $('#account-editor').elements.experience.value = '0'
})
$('#account-editor').addEventListener('submit', async (event) => {
    event.preventDefault()
    // Every account commit reloads all editors, not only the one being saved.
    if (!(await confirmDiscard('保存本次操作', ['asset', 'task']))) return
    void accountTask(async (id) => {
        const profile = state.accountProfile
        if (!profile || profile.playerId !== id) throw new Error('请重新读取玩家资料。')
        await accountPreview(id, 'edit', { version: profile.version, changes: accountChanges() })
    })
})
$('#export-backup').addEventListener('click', () =>
    accountTask(async (id) => {
        downloadBackup(await api(`players/${id}/backup`))
        $('#account-error').classList.add('success')
        $('#account-error').textContent = '备份已生成，请检查浏览器下载。'
    }),
)
$('#import-backup').addEventListener('click', () => {
    $('#backup-file').value = ''
    $('#backup-file').click()
})
$('#backup-file').addEventListener('change', async () => {
    const file = $('#backup-file').files[0]
    if (!file || !(await confirmDiscard('还原备份'))) return
    void accountTask(async (id) => {
        if (file.size > 16 * 1024 * 1024) throw new Error('备份文件不能超过16 MiB。')
        let backup
        try {
            backup = JSON.parse(await file.text())
        } catch {
            throw new Error('无法读取JSON备份文件。')
        }
        const profile = await api(`players/${id}/profile`)
        await accountPreview(id, 'restore', { version: profile.version, backup })
    })
})
$('#copy-form').elements.mode.addEventListener('change', () => {
    const { mode, target } = $('#copy-form').elements,
        uid = mode.value === 'targetId'
    $('#copy-label').textContent = uid ? 'UID' : 'openid'
    target.inputMode = uid ? 'numeric' : 'text'
    target.pattern = uid ? '[1-9][0-9]*' : '.*'
    target.value = ''
})
$('#copy-form').addEventListener('submit', (event) => {
    event.preventDefault()
    const { mode, target } = $('#copy-form').elements,
        uid = mode.value === 'targetId'
    void accountTask(async (id) => {
        const input = { [mode.value]: uid ? Number(target.value) : target.value },
            result = await api(`players/${id}/copy-preview`, input)
        // Nothing is overwritten by a new account, so it needs no confirmation.
        if (result.created) {
            const made = await api(`players/${id}/account-commit`, {
                token: result.token,
                requestId: requestId(),
                confirmed: true,
            })
            target.value = ''
            notice(`复制完成 · UID ${made.playerId}\n${made.message}`)
            await refresh()
            return
        }
        if (state.player?.id !== id || !(await confirmDiscard('复制存档'))) return
        showAccountPreview(result.playerId, 'copy', result.target.name, result, input)
    })
})
// Keeps the last complete login and what follows from it. A capture may be far
// larger than that, and what the player sent stays on this computer.
async function trimCapture(file, progress) {
    const id = (line) => Number(/"msgId":\s*(\d+)/.exec(line)?.[1])
    let current = null,
        complete = null,
        sample = [],
        tail = '',
        read = 0,
        seen = 0
    const take = (line) => {
        const message = id(line)
        if (!message) return
        if (sample.length < 3) sample.push(line.slice(0, 1e6))
        const sent = /"direction":\s*"send"/.test(line)
        if (sent) {
            if (message !== 5001 || /"reconnect":\s*true/.test(line)) return
            if (current?.entered) complete = current
            current = { lines: ['{"direction":"send","msg":{"msgId":5001}}'], entered: false }
            seen = 0
            return
        }
        if (!current) {
            if (message !== 5001) return
            current = { lines: [], entered: false }
        }
        if (current.entered) {
            // Mails come whenever the mailbox is opened, the rest right away.
            const mail = message >= 5900 && message <= 5909
            if (!mail && !([6102, 9103].includes(message) && ++seen <= 60)) return
        }
        // The text already holds what the raw bytes say.
        current.lines.push(line.replace(/"bytes":\s*"[^"]*"/, '"bytes":null'))
        if (message === 9100 && !/"errorId":\s*[1-9]/.test(line)) current.entered = true
    }
    const reader = file.stream().getReader(),
        decoder = new TextDecoder()
    for (;;) {
        const { done, value } = await reader.read()
        const lines = (tail + decoder.decode(value, { stream: !done })).split('\n')
        tail = lines.pop()
        lines.forEach(take)
        if (done) break
        read += value.length
        progress(Math.floor((read / file.size) * 100))
    }
    take(tail)
    const result = current?.entered ? current : (complete ?? current)
    return (result?.lines ?? sample).join('\n')
}
function captureStep(step) {
    state.captureStep = step
    $('#capture-input').hidden = step !== 'input'
    $('#capture-back').hidden = step === 'input' || step === 'done'
    $('#capture-submit').hidden = step === 'missing'
    $('#capture-submit').textContent = { ready: '导入为新玩家', done: '查看玩家' }[step] ?? '检查抓包'
    $('#capture-cancel').textContent = step === 'done' ? '关闭' : '取消'
    $('#capture-error').textContent = ''
    if (step === 'input') $('#capture-result').replaceChildren()
}
function captureList(title, rows, tone) {
    const node = el('section', `capture-list${tone ? ' ' + tone : ''}`),
        list = el('ul')
    list.append(...rows.map((text) => el('li', '', text)))
    node.append(el('h3', '', title), list)
    return node
}
function showMissing(rows) {
    const groups = new Map()
    for (const { data, action } of rows) groups.set(action, [...(groups.get(action) ?? []), data])
    $('#capture-result').replaceChildren(
        el('p', 'capture-verdict', '抓包数据不完整，没有导入。'),
        ...[...groups].map(([action, items]) => {
            const node = captureList('缺少的数据', items, 'missing')
            node.append(el('p', '', `需要的操作：${action}，然后重新选择新的抓包文件。`))
            return node
        }),
    )
    captureStep('missing')
}
function showCapture(result) {
    const rows = el('div', 'capture-summary')
    rows.append(
        ...[...result.summary, ['新玩家的 openid', result.openId]].map(([title, value]) => {
            const row = el('div', 'preview-row')
            row.append(el('span', '', title), el('strong', '', value))
            return row
        }),
    )
    $('#capture-result').replaceChildren(
        // What gets left out must be visible without scrolling.
        ...(result.skipped.length ? [captureList('这次没能导入的内容', result.skipped, 'missing')] : []),
        rows,
        captureList('不会导入的内容', result.notImported),
    )
    captureStep('ready')
}
$('#capture-open').addEventListener('click', () => {
    $('#capture-form').reset()
    captureStep('input')
    $('#capture-dialog').showModal()
})
$('#capture-cancel').addEventListener('click', () => $('#capture-dialog').close())
$('#capture-back').addEventListener('click', () => {
    $('#capture-form').elements.file.value = ''
    captureStep('input')
})
$('#capture-dialog').addEventListener('cancel', (event) => {
    if ($('#capture-submit').disabled) event.preventDefault()
})
$('#capture-form').addEventListener('submit', async (event) => {
    event.preventDefault()
    const { file, openId } = $('#capture-form').elements,
        submit = $('#capture-submit'),
        step = state.captureStep
    if (step === 'done') {
        $('#capture-dialog').close()
        selectPlayer(state.captured).catch(showError)
        return
    }
    if (submit.disabled || step === 'missing') return
    $('#capture-error').textContent = ''
    submit.disabled = $('#capture-cancel').disabled = $('#capture-back').disabled = true
    try {
        if (step === 'ready') {
            submit.textContent = '正在导入…'
            const result = await api('capture-commit', state.captureCommit)
            state.captured = result.playerId
            $('#capture-result').replaceChildren(el('p', 'capture-verdict done', result.message + '。'))
            captureStep('done')
            loadPlayers().catch(showError)
        } else {
            const capture = await trimCapture(file.files[0], (percent) => {
                submit.textContent = `正在读取 ${percent}%`
            })
            submit.textContent = '正在检查…'
            const result = await api('capture-preview', { openId: openId.value, capture })
            if (result.missing.length) showMissing(result.missing)
            else {
                state.captureCommit = { token: result.token, requestId: requestId(), confirmed: true }
                showCapture(result)
            }
        }
    } catch (error) {
        captureStep(step)
        $('#capture-error').textContent = error.message
        if (error.status === 401) $('#capture-dialog').close()
    } finally {
        submit.disabled = $('#capture-cancel').disabled = $('#capture-back').disabled = false
    }
})
$('#download-rollback').addEventListener('click', () => {
    if (!state.rollbackBackup) return
    downloadBackup(
        state.rollbackBackup,
        { restore: 'before-restore', copy: 'before-copy' }[state.draft?.accountKind] ?? 'before-change',
    )
    $('#download-rollback').textContent = '已下载备份，可再次下载'
    $('#download-rollback').classList.add('done')
    $('#risk-check').disabled = false
    $('#execute-button').disabled = false
})
for (const node of document.querySelectorAll('[data-asset-kind]'))
    node.addEventListener('click', () => {
        selectSaveView('assets', node.dataset.assetKind).catch(assetError)
    })
for (const tabs of document.querySelectorAll('[data-save-tabs]'))
    saveGroup(tabs).addEventListener('click', () => {
        // The group is already open: its tabs are in view.
        if (!tabs.hidden) return
        const kind = tabs.dataset.last ?? tabs.querySelector('[data-asset-kind]').dataset.assetKind
        selectSaveView('assets', kind).catch(assetError)
    })
for (const node of document.querySelectorAll('[data-save-view]'))
    node.addEventListener('click', () => selectSaveView(node.dataset.saveView).catch(showError))
$('#asset-search').addEventListener('submit', (event) => {
    event.preventDefault()
    loadAssets().catch(assetError)
})
liveSearch($('#asset-search').elements.query, () => loadAssets().catch(assetError))
$('#asset-editor').addEventListener('submit', (event) => {
    event.preventDefault()
    void previewAsset('update')
})
$('#asset-delete').addEventListener('click', () => {
    void previewAsset('delete')
})
$('#pet-rollback').addEventListener('click', () => {
    const backup = petBackup
    if (!backup?.checksum || state.player?.id !== backup.id || state.page !== 'pet-editor') return
    void accountTask(
        (id) => persistPet(id, 'pet-rollback', { version: backup.version, checksum: backup.checksum }),
        '#asset-error',
    )
})
$('#pet-refresh').addEventListener('click', async () => {
    const player = state.player
    if (!player || state.accountBusy) return
    try {
        const updated = await api('players/' + player.id)
        if (state.player?.id !== player.id || state.page !== 'pet-editor') return
        const changed = state.player.online !== updated.online
        const pending = changed && unsavedChanges(['asset']).length > 0
        state.player = updated
        renderPlayer()
        await readPetBackup()
        if (changed && pending) {
            notice(
                updated.online
                    ? '玩家已上线，未保存的奇波修改仍保留；请退出游戏后再保存。'
                    : '玩家已离线，可以继续保存未提交的奇波修改。',
                updated.online,
            )
        } else if (changed && state.assetSelection)
            await loadAsset(player.id, 'pets', state.assetSelection.item.key).catch(assetError)
        else if (!state.assetSelection) await loadAssets()
    } catch (error) {
        assetError(error)
    }
})
$('#bulk-form').addEventListener('submit', (event) => {
    event.preventDefault()
    void previewBulk([...state.bulkKeys])
})
$('#bulk-all').addEventListener('click', () => void previewBulk('all'))
$('#bulk-clear').addEventListener('click', clearBulk)
$('#task-search').addEventListener('submit', (event) => {
    event.preventDefault()
    loadTasks().catch(showError)
})
liveSearch($('#task-search').elements.query, () => loadTasks())
for (const name of ['type', 'status'])
    $('#task-search').elements[name].addEventListener('change', () => loadTasks().catch(showError))
$('#task-status').addEventListener('change', () => {
    const item = state.taskSelection?.item
    if (item && $('#task-status').value === 'active' && item.status !== 'active') {
        for (const select of document.querySelectorAll('.task-node-state'))
            select.value =
                item.suggestedActive.length === 1 && item.suggestedActive[0] === Number(select.dataset.node)
                    ? 'active'
                    : 'unstarted'
        for (const node of item.nodes.filter((n) => n.type === 10))
            document.querySelector(`.task-node-state[data-node="${node.id}"]`).value = 'finished'
        $('#task-trace').checked = item.type === 1
    }
    taskControls()
})
$('#task-node-query').addEventListener('input', filterTaskNodes)
$('#task-locate').addEventListener('click', locateTaskNode)
$('#task-editor').addEventListener('submit', (event) => {
    event.preventDefault()
    void previewTask()
})
$('#task-release').addEventListener('click', () => {
    void previewTask(true)
})
$('#resource-search').addEventListener('submit', (event) => {
    event.preventDefault()
    loadResources().catch(showError)
})
liveSearch($('#resource-search').elements.query, () => loadResources())
$('#resource-search').addEventListener('change', (event) => {
    if (!['type', 'category'].includes(event.target.name)) return
    if (event.target.name === 'type') {
        state.resource = null
        resetPetAppearance()
        renderResourceChoice()
        $('#resource-list').replaceChildren()
    }
    loadResources().catch(showError)
})
$('#grant-form').addEventListener('submit', (event) => {
    event.preventDefault()
    if (!state.resource) {
        notice('请先选择要发放的资源。', true)
        return
    }
    const args = [String(state.resource.type), String(state.resource.id), $('#quantity').value]
    let specialLabel = ''
    if (state.resource.type === 5) {
        if (state.petAppearanceLoading || $('#pet-special').disabled) {
            notice('请等待奇波特殊类型加载完成，或重新选择该奇波。', true)
            return
        }
        const type = $('#pet-special').value
        if (type !== '0') args.push(type)
        specialLabel = ` · ${$('#pet-special').selectedOptions[0].textContent}`
    }
    const label = `发放 ${state.resource.name}${specialLabel} × ${$('#quantity').value}`
    ;(toGroup('#grant-form') ? previewGroupGrant(args, label) : preview('give', args, label)).catch(showError)
})
for (const node of $('#grant-form').elements.recipients) node.addEventListener('change', renderGrantTarget)
$('#group-page').addEventListener('click', () => {
    for (const box of document.querySelectorAll('#player-list .asset-check input')) if (!box.checked) box.click()
})
$('#group-clear').addEventListener('click', clearGroup)
$('#group-kick').addEventListener('click', previewGroupKick)
for (const [id, form, page] of [
    ['#group-grant', '#grant-form', 'resources'],
    ['#group-mail', '#mail-form', 'mail'],
])
    $(id).addEventListener('click', () => {
        $(form).elements.recipients.value = 'group'
        renderGroup()
        navigate(page).catch(showError)
    })
$('#mail-form').addEventListener('submit', (event) => {
    event.preventDefault()
    previewMail().catch((error) => {
        $('#mail-error').textContent = error.message
    })
})
for (const node of $('#mail-form').elements.recipients) node.addEventListener('change', renderMailTarget)
$('#mail-clear').addEventListener('click', clearMail)
clearMail()
renderGroup()
$('#opening-search').addEventListener('submit', (event) => {
    event.preventDefault()
    loadOpenings().catch(showError)
})
$('#opening-search').elements.query.addEventListener('input', renderOpenings)
for (const node of $('#opening-search').elements.kind)
    node.addEventListener('change', () => {
        $('#opening-list').replaceChildren()
        loadOpenings().catch(showError)
    })
$('#opening-form').addEventListener('input', () => {
    $('#opening-error').textContent = ''
})
$('#opening-form').addEventListener('submit', (event) => {
    event.preventDefault()
    $('#opening-error').textContent = ''
    try {
        if (!openingChanged()) throw new Error('没有修改。')
        previewOpening(opening.row, openingInput())
    } catch (error) {
        $('#opening-error').textContent = error.message
    }
})
$('#opening-reset').addEventListener('click', () => previewOpening(opening.row, null))
$('#activity-reset').addEventListener('click', () => previewActivityReset(opening.row))
$('#gift-search').addEventListener('submit', (event) => {
    event.preventDefault()
    loadGifts().catch(showError)
})
liveSearch($('#gift-search').elements.query, () => loadGifts())
$('#gift-add').addEventListener('click', () => {
    openGift(null)
    $('#gift-form').elements.code.focus()
    giftEditor.load().catch(showError)
})
$('#gift-back').addEventListener('click', async () => {
    if (!(await confirmDiscard('返回列表', ['gift']))) return
    closeGift()
    loadGifts(giftPage).catch(showError)
})
$('#gift-form').addEventListener('submit', (event) => {
    event.preventDefault()
    try {
        previewGift()
    } catch (error) {
        $('#gift-error').textContent = error.message
    }
})
$('#ban-open').addEventListener('click', () => {
    const form = $('#ban-form')
    form.dataset.player = String(state.player.id)
    form.hidden = false
    form.elements.reason.value ||= state.player.ban?.reason ?? ''
    form.elements.reason.focus()
})
$('#ban-form').elements.hours.addEventListener('change', renderBanLength)
$('#ban-cancel').addEventListener('click', closeBanForm)
$('#ban-form').addEventListener('submit', (event) => {
    event.preventDefault()
    const { hours, until, reason } = event.currentTarget.elements
    if (!reason.value.trim()) {
        showError(new Error('请填写封禁理由。'))
        return
    }
    const end = {
        latest: () => ({ until: LONG_BAN_END }),
        custom: () => ({ until: readLocalTime(until) }),
    }[hours.value]?.() ?? { hours: Number(hours.value) }
    if (end.until !== undefined && !(end.until > Date.now() / 1000)) {
        showError(new Error('到期时间已经过去，封禁不会生效，请选择晚于现在的时间。'))
        return
    }
    previewBan({ banned: true, ...end, reason: reason.value.trim() }).catch(showError)
})
$('#kick').addEventListener('click', previewKick)
$('#maintenance-form').elements.duration.addEventListener('change', renderMaintenanceLength)
$('#maintenance-form').addEventListener('submit', (event) => {
    event.preventDefault()
    previewMaintenance(true).catch(showError)
})
$('#maintenance-end').addEventListener('click', () => previewMaintenance(false).catch(showError))
renderMaintenanceLength()
$('#unban').addEventListener('click', () => previewBan({ banned: false }).catch(showError))
$('#command-query').addEventListener('input', renderCommandList)
$('#command-form').addEventListener('submit', (event) => {
    event.preventDefault()
    if (commandPick && !commandPick.choice) {
        showError(new Error(commandPick.missing))
        return
    }
    const args = [...$('#command-arguments').querySelectorAll('[name^=arg]')]
        .map((input) => input.value.trim())
        .filter(Boolean)
    preview(state.command, args, commandPick?.choice.label, commandPick?.choice.warning).catch(showError)
})
$('#terminal-form').addEventListener('submit', (event) => {
    event.preventDefault()
    const line = event.currentTarget.elements.command.value.trim()
    if (!line) return
    if (state.history.at(-1) !== line) state.history.push(line)
    state.historyIndex = state.history.length
    const [command, ...args] = line.split(/\s+/)
    preview(command, args).catch(showError)
})
$('#terminal-form').elements.command.addEventListener('input', renderTerminalHint)
$('#terminal-form').elements.command.addEventListener('keydown', (event) => {
    const step = { ArrowUp: -1, ArrowDown: 1 }[event.key]
    if (!step || event.isComposing || !state.history.length) return
    event.preventDefault()
    state.historyIndex = Math.max(0, Math.min(state.history.length, state.historyIndex + step))
    event.currentTarget.value = state.history[state.historyIndex] ?? ''
    renderTerminalHint()
})
$('#execute-form').addEventListener('submit', execute)
$('#cancel-preview').addEventListener('click', () => {
    if (!state.busy) {
        state.draft = null
        void closePreviewDialog()
    }
})
$('#discard-dialog form').addEventListener('submit', (event) => {
    event.preventDefault()
    answerDiscard(event.submitter?.value === 'discard')
})
$('#discard-dialog').addEventListener('cancel', (event) => {
    event.preventDefault()
    answerDiscard(false)
})
$('#preview-dialog').addEventListener('cancel', (event) => {
    event.preventDefault()
    if (state.busy || previewClosing) return
    state.draft = null
    void closePreviewDialog()
})
$('#preview-dialog').addEventListener('close', () => {
    if ($('#preview-dialog').open) return
    ++previewMotionToken
    $('#modal-backdrop').hidden = true
    previewClosing = false
    state.rollbackBackup = null
})
$('#refresh-records').addEventListener('click', () => loadRecords().catch(showError))
// Drafts live in this tab's session storage: they survive a reload but not closing the tab.
window.addEventListener('pagehide', saveDraft)
document.addEventListener('visibilitychange', () => {
    if (document.hidden) saveDraft()
})
window.addEventListener('beforeunload', (event) => {
    // Browsers show their own wording here; custom text is not supported.
    if (unsavedChanges(allEditors).length) event.preventDefault()
})
window.addEventListener('hashchange', () => {
    if (state.csrf && location.hash.slice(1) !== state.page) navigate(location.hash.slice(1)).catch(showError)
})
setInterval(() => {
    if (!document.hidden) refresh()
}, 5000)
try {
    await enterWorkspace((await api('session')).csrf)
} catch (error) {
    if (error.status !== 401) $('#login-error').textContent = error.message
    const mail = JSON.parse(sessionStorage.getItem(MAIL_KEY) ?? 'null')
    const storedGift = JSON.parse(sessionStorage.getItem(GIFT_KEY) ?? 'null')
    const storedOpening = JSON.parse(sessionStorage.getItem(OPENING_KEY) ?? 'null')
    const labels = [
        ...(storedDraft()?.labels ?? []),
        ...(mail?.unsent ? [mailLabel(mail.input)] : []),
        ...(storedGift?.unsaved ? [giftLabel(storedGift.input.code)] : []),
        ...(storedOpening ? [openingLabel(storedOpening.row)] : []),
    ]
    if (labels.length && !state.csrf) {
        $('#login-notice').hidden = false
        $('#login-notice').textContent = `登录后会恢复未保存的修改：\n${labels.join('\n')}`
    }
}
