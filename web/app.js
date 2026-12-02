const $ = (selector) => document.querySelector(selector)
const state = {
    csrf: '',
    page: 'overview',
    player: null,
    resource: null,
    resourceMeta: null,
    commands: [],
    playerPage: 1,
    resourcePage: 1,
    recordPage: 1,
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
}
const titles = {
    overview: '服务概览',
    players: '玩家管理',
    resources: '资源发放',
    commands: '快捷 GM',
    records: '操作记录',
}
const kinds = { 1: '角色', 3: '物品', 5: '奇波', 9: '灵子', 10: '货币' }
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

function notice(message, failure = false) {
    $('#notice').hidden = false
    $('#notice').classList.toggle('failure', failure)
    $('#notice').textContent = message
}
function showError(error) {
    notice(error.message || '请求失败，请稍后重试。', true)
}
function loggedOut() {
    state.csrf = ''
    state.player = null
    state.draft = null
    state.pickSignature = ''
    state.resourceMeta = null
    resetPetAppearance()
    state.accountProfile = null
    state.accountPlayerId = null
    state.rollbackBackup = null
    $('#account-editor').reset()
    $('#account-editor').hidden = true
    $('#backup-file').value = ''
    resetAssetEditor()
    $('#asset-list').replaceChildren()
    void closePreviewDialog(true)
    $('#workspace').hidden = true
    $('#login-screen').hidden = false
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
        if (response.status === 401) loggedOut()
        const error = new Error(data.message || '请求失败')
        error.status = response.status
        error.data = data
        throw error
    }
    return data
}
function badge(online) {
    return el('span', `badge${online ? '' : ' offline'}`, online ? '在线' : '离线')
}
function empty(container, text) {
    container.replaceChildren(el('div', 'empty-state', text))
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
    state.page = page
    $('#notice').hidden = true
    location.hash = page
    for (const node of document.querySelectorAll('.panel')) node.hidden = node.id !== `panel-${page}`
    for (const node of document.querySelectorAll('[data-page]')) {
        node.classList.toggle('active', node.dataset.page === page)
        if (node.dataset.page === page) node.setAttribute('aria-current', 'page')
        else node.removeAttribute('aria-current')
    }
    $('#page-title').textContent = $('#breadcrumb').textContent = titles[page]
    setNavigation()
    window.scrollTo(0, 0)
    if (page === 'players') await loadPlayers(state.playerPage)
    if (page === 'resources') await loadResources(state.resourcePage)
    if (page === 'records') await loadRecords(state.recordPage)
    if (page === 'overview') await refresh()
}
function renderPlayer() {
    const player = state.player
    $('#target-name').textContent = player ? player.name || '未命名玩家' : '未选择'
    $('#target-meta').textContent = player
        ? `UID ${player.id} · Lv.${player.level} · ${player.online ? '在线' : '离线'}`
        : ''
    $('#choose-player').textContent = player ? '切换玩家' : '选择玩家'
    $('#player-detail').hidden = !player
    $('#account-tools').hidden = !player
    $('#asset-tools').hidden = !player
    if (state.accountPlayerId !== player?.id) {
        state.accountPlayerId = player?.id ?? null
        state.accountProfile = null
        $('#account-editor').reset()
        $('#account-editor').hidden = true
        $('#backup-file').value = ''
        $('#account-error').textContent = ''
        state.assetKind = 'items'
        $('#asset-search').reset()
        resetAssetEditor()
        $('#asset-error').textContent = ''
        if (player)
            loadAssets().catch((error) => {
                $('#asset-error').textContent = error.message
            })
    }
    $('#edit-player').disabled = $('#import-backup').disabled = !player || player.online || state.accountBusy
    $('#export-backup').disabled = !player || state.accountBusy
    $('#asset-save').disabled = !player || player.online || state.accountBusy || !state.assetSelection?.item.canEdit
    $('#asset-delete').disabled =
        !player ||
        player.online ||
        state.accountBusy ||
        !state.assetSelection ||
        !!state.assetSelection.item.deleteReason
    for (const node of document.querySelectorAll('#asset-fields input,#asset-fields select'))
        node.disabled = !player || player.online || state.accountBusy || !state.assetSelection?.item.canEdit
    $('#account-status').textContent = player?.online
        ? '玩家在线，可导出实时备份；编辑与恢复需先退出游戏。'
        : '编辑与恢复下次登录生效。备份仅恢复到当前UID。'
    if (!player) return
    const detail = el('div', 'detail-grid')
    for (const [label, value] of [
        ['玩家 UID', player.id],
        ['等级', player.level],
        ['地图', player.mapId],
        ['状态', player.online ? '在线' : '离线'],
        ['尤尼', player.gold],
        ['秘虹晶', player.diamond],
        ['角色 / 奇波', `${player.heroes} / ${player.pets}`],
        ['灵子', player.essences],
    ]) {
        const item = el('div')
        item.append(el('small', '', label), el('strong', '', String(value ?? '—')))
        detail.append(item)
    }
    $('#player-detail').replaceChildren(el('h2', '', `${player.name || '未命名玩家'} 的资料`), detail)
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
        ...rows.map(([title, value]) => {
            const row = el('div', 'preview-row')
            row.append(el('span', '', title), el('strong', '', String(value)))
            return row
        }),
    )
}
async function accountPreview(id, kind, input) {
    const result = await api(`players/${id}/${kind}-preview`, input)
    if (state.player?.id !== id) return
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
        ['目标玩家', `${state.player.name || '未命名玩家'} · UID ${id}`],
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
        ...result.summary,
        ...result.warnings.map((text) => ['来源提示', text]),
        ['生效方式', '保存后，下次登录同步；预览5分钟有效'],
    ])
    $('#download-rollback').hidden = !state.rollbackBackup
    $('#download-rollback').textContent = kind === 'asset' ? '下载修改前备份' : '下载覆盖前备份'
    $('#risk-row').hidden = false
    $('#risk-check').checked = false
    $('#risk-check').required = true
    $('#risk-check').disabled = !!state.rollbackBackup
    $('#risk-label').textContent = state.rollbackBackup
        ? kind === 'asset'
            ? '我已保存修改前备份，确认目标玩家与资产变更'
            : '我已保存覆盖前备份，确认覆盖该玩家的个人存档'
        : '确认目标玩家与修改内容'
    $('#execute-error').textContent = ''
    $('#execute-button').textContent = '确认执行'
    $('#execute-button').disabled = !!state.rollbackBackup
    showPreviewDialog()
}
let assetListSerial = 0,
    assetDetailSerial = 0
function resetAssetEditor() {
    ++assetDetailSerial
    state.assetSelection = null
    $('#asset-editor').hidden = true
    $('#asset-fields').replaceChildren()
    $('#asset-save').disabled = $('#asset-delete').disabled = true
}
function assetError(error) {
    $('#asset-error').textContent = error.message
}
async function loadAssets(page = 1) {
    if (!state.player) return
    const id = state.player.id,
        kind = state.assetKind,
        serial = ++assetListSerial
    for (const node of document.querySelectorAll('[data-asset-kind]'))
        node.setAttribute('aria-pressed', String(node.dataset.assetKind === kind))
    empty($('#asset-list'), '正在读取已有实例…')
    const query = new FormData($('#asset-search')).get('query')
    const result = await api(`players/${id}/assets?kind=${kind}&page=${page}&q=${encodeURIComponent(query)}`)
    if (serial !== assetListSerial || state.player?.id !== id || state.assetKind !== kind) return
    state.player.online = result.online
    $('#asset-list').replaceChildren(
        ...result.items.map((item) => {
            const row = el('div', 'asset-row'),
                copy = el('div')
            copy.append(
                el('strong', '', item.name),
                el('small', '', `${item.detail} · ID ${item.configId}`),
                el('small', '', `实例 ${item.key}`),
            )
            row.append(
                copy,
                button('编辑', () => loadAsset(id, kind, item.key).catch(assetError)),
            )
            return row
        }),
    )
    if (!result.items.length) empty($('#asset-list'), '没有匹配的已有实例。新增资源请使用资源发放。')
    paginate($('#asset-pages'), result, 20, (page) => loadAssets(page).catch(assetError))
    renderPlayer()
}
async function loadAsset(id, kind, key) {
    resetAssetEditor()
    const serial = assetDetailSerial
    $('#asset-error').textContent = ''
    const result = await api(`players/${id}/assets?kind=${kind}&key=${encodeURIComponent(key)}`)
    if (serial !== assetDetailSerial || state.player?.id !== id || state.assetKind !== kind) return
    state.player.online = result.online
    state.assetSelection = { id, kind, version: result.version, item: result.item }
    const item = result.item,
        form = $('#asset-editor')
    $('#asset-title').textContent = item.name
    $('#asset-identity').textContent = `配置ID ${item.configId} · 实例 ${item.key}`
    $('#asset-note').textContent =
        item.note + (result.online ? ' 玩家在线，仅可查看。' : ' 保存需下载修改前备份，下次登录生效。')
    $('#asset-delete-reason').textContent = item.deleteReason
    $('#asset-fields').replaceChildren(
        ...item.fields.map((field) => {
            const label = el('label', '', field.label),
                input = el(field.type === 'select' ? 'select' : 'input')
            input.name = field.key
            if (field.type === 'boolean') {
                input.type = 'checkbox'
                input.checked = item.values[field.key]
                label.className = 'check-row'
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
            input.disabled = !item.canEdit || result.online
            label.append(input)
            return label
        }),
    )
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
    const first = form.querySelector('input,select')
    if (first && !first.disabled) first.focus()
}
async function previewAsset(action) {
    await accountTask(async (id) => {
        const selected = state.assetSelection
        if (!selected || selected.id !== id) throw new Error('请重新选择实例。')
        const operation = { kind: selected.kind, key: selected.item.key, action }
        if (action === 'update') {
            const changes = {}
            for (const field of selected.item.fields) {
                const node = $('#asset-editor').elements.namedItem(field.key)
                const value =
                    field.type === 'boolean'
                        ? node.checked
                        : ['number', 'select'].includes(field.type)
                          ? Number(node.value)
                          : node.value
                if (value !== selected.item.values[field.key]) changes[field.key] = value
            }
            operation.changes = changes
        }
        await accountPreview(id, 'asset', { version: selected.version, operation })
    }, '#asset-error')
}
async function refresh() {
    if (!state.csrf || state.refreshBusy) return
    state.refreshBusy = true
    try {
        const summary = await api('overview')
        $('#service-status').textContent = summary.gmEnabled ? '服务运行中' : 'GM 已关闭'
        $('#service-status').classList.toggle('warning', !summary.gmEnabled)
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
        $('#last-refresh').textContent = `更新于 ${new Date().toLocaleTimeString('zh-CN')}`
        if (state.player) {
            const id = state.player.id
            const player = await api(`players/${id}`)
            if (state.player?.id === id) {
                state.player = player
                renderPlayer()
            }
        }
        if (state.page === 'overview') {
            const players = await api('players')
            const picks = [...players.items].sort((a, b) => Number(b.online) - Number(a.online)).slice(0, 4)
            const signature = JSON.stringify([picks, state.player?.id])
            if (state.pickSignature === signature || $('#overview-players').contains(document.activeElement)) return
            state.pickSignature = signature
            $('#overview-players').replaceChildren(
                ...picks.map((player) => {
                    const row = el('div', 'pick-row'),
                        copy = el('div')
                    const avatar = el('img', 'pick-avatar')
                    avatar.src = '/gm/assets/starborn-female-avatar-v1.webp'
                    avatar.alt = ''
                    copy.append(
                        el('strong', '', player.name || '未命名玩家'),
                        el('small', '', `UID ${player.id} · Lv.${player.level}`),
                    )
                    row.append(
                        avatar,
                        copy,
                        badge(player.online),
                        button(
                            state.player?.id === player.id ? '已选中' : '选择',
                            async () => {
                                state.player = await api(`players/${player.id}`)
                                renderPlayer()
                                await navigate('resources')
                            },
                            'pick-select',
                        ),
                    )
                    return row
                }),
            )
            if (!picks.length) empty($('#overview-players'), '暂无玩家')
        }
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
async function loadPlayers(page = 1) {
    state.playerPage = page
    const version = ++playerSearchVersion
    empty($('#player-list'), '正在查找玩家…')
    const query = new FormData($('#player-search')).get('query')
    const result = await api(`players?page=${page}&q=${encodeURIComponent(query)}`)
    if (version !== playerSearchVersion) return
    const rows = result.items.map((player) => {
        const row = el('div', 'player-row'),
            name = el('div'),
            avatar = el('img', 'player-avatar')
        avatar.src = '/gm/assets/starborn-female-avatar-v1.webp'
        avatar.alt = ''
        name.append(
            el('strong', '', player.name || '未命名玩家'),
            el('small', '', `UID ${player.id} · Lv.${player.level}`),
        )
        row.append(
            avatar,
            name,
            badge(player.online),
            button(state.player?.id === player.id ? '已选中' : '选择玩家', async () => {
                state.player = await api(`players/${player.id}`)
                renderPlayer()
                await loadPlayers(page)
                notice(`已选择 ${state.player.name || '未命名玩家'}（UID ${player.id}）。`)
            }),
        )
        return row
    })
    $('#player-list').replaceChildren(...rows)
    if (!rows.length) empty($('#player-list'), '没有找到玩家，试试其他 UID 或昵称。')
    paginate($('#player-pages'), result, 20, loadPlayers)
}
async function loadResources(page = 1) {
    state.resourcePage = page
    const version = ++resourceSearchVersion
    if (!state.resourceMeta) {
        const metadata = await api('resource-categories')
        if (version !== resourceSearchVersion) return
        state.resourceMeta = metadata
        const typeSelect = $('#resource-search select[name="type"]'),
            selectedType = typeSelect.value
        typeSelect.replaceChildren(
            ...metadata.types.map((row) => {
                const option = el('option', '', row.name)
                option.value = String(row.id)
                return option
            }),
        )
        typeSelect.value = selectedType
        $('#resource-search select[name="category"]').replaceChildren(
            ...metadata.itemCategories.map((row) => {
                const option = el('option', '', row.name)
                option.value = row.id
                return option
            }),
        )
    }
    const commonItems = $('#resource-search select[name="type"]').value === '3'
    $('#item-category-field').hidden = !commonItems
    if (!commonItems) $('#resource-search select[name="category"]').value = ''
    const form = new FormData($('#resource-search'))
    empty($('#resource-list'), '正在读取当前版本资源…')
    const result = await api(
        `resources?page=${page}&type=${form.get('type')}&category=${encodeURIComponent(form.get('category') || '')}&q=${encodeURIComponent(form.get('query'))}`,
    )
    if (version !== resourceSearchVersion) return
    $('#resource-list').replaceChildren(
        ...result.items.map((resource) => {
            const node = button(
                '',
                async () => {
                    state.resource = resource
                    for (const item of document.querySelectorAll('.resource-item')) item.classList.remove('selected')
                    node.classList.add('selected')
                    $('#resource-choice').textContent =
                        `${resource.name}\n${resource.categoryName || kinds[resource.type]} · ID ${resource.id}`
                    $('#quantity').value = '1'
                    $('#quantity').max = resource.type === 1 ? '1' : '1000000'
                    await loadPetAppearance(resource)
                },
                'resource-item',
            )
            if (state.resource?.id === resource.id && state.resource?.type === resource.type)
                node.classList.add('selected')
            const copy = el('div')
            copy.append(
                el('strong', '', resource.name),
                el(
                    'small',
                    '',
                    `ID ${resource.id} · ${resource.categoryName || kinds[resource.type]}${resource.rarity ? ` · 稀有度 ${resource.rarity}` : ''}`,
                ),
            )
            node.append(copy)
            return node
        }),
    )
    if (!result.items.length) empty($('#resource-list'), '没有匹配的资源，请调整类别或关键词。')
    paginate($('#resource-pages'), result, 30, loadResources)
}
function renderCommand() {
    const definition = state.commands.find((item) => item.name === $('#command-select').value)
    if (!definition) return
    $('#command-arguments').replaceChildren(
        ...definition.args.map((argument, index) => {
            const label = el('label', '', argument),
                input = el('input')
            input.name = `arg${index}`
            input.maxLength = 128
            input.required = !argument.startsWith('可选')
            if (argument === 'on|off') input.value = 'on'
            label.append(input)
            return label
        }),
    )
    $('#command-hint').textContent = definition.offline
        ? definition.name === 'give'
            ? '离线可用类型：1 角色 · 3 物品 · 5 奇波 · 9 灵子 · 10 货币'
            : ''
        : '需要玩家在线'
}
function requestId() {
    if (globalThis.crypto?.randomUUID) return crypto.randomUUID()
    // getRandomValues is available on LAN HTTP even where randomUUID is not.
    return [...crypto.getRandomValues(new Uint8Array(24))].map((n) => n.toString(16).padStart(2, '0')).join('')
}
async function preview(command, args, label) {
    if (!state.player) {
        notice('请先选择目标玩家。', true)
        await navigate('players')
        return
    }
    state.player = await api(`players/${state.player.id}`)
    renderPlayer()
    const normalized = command.toLowerCase().replace(/^\//, '')
    const definition = state.commands.find((item) => item.name === normalized || item.aliases.includes(normalized))
    if (!definition) throw new Error('不支持的 GM 命令，请从快捷操作中选择。')
    if (
        !state.player.online &&
        (!definition.offline || (definition.name === 'give' && ![1, 3, 5, 9, 10].includes(Number(args[0]))))
    )
        throw new Error('该操作要求玩家在线。离线仅支持五类资源发放。')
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
    previewRows(rows)
    state.rollbackBackup = null
    $('#download-rollback').hidden = true
    $('#risk-check').disabled = false
    $('#risk-label').textContent = '确认目标玩家与操作影响'
    $('#execute-button').disabled = false
    $('#risk-row').hidden = !definition.confirm
    $('#risk-check').checked = false
    $('#risk-check').required = definition.confirm
    $('#execute-error').textContent = ''
    $('#execute-button').textContent = '确认执行'
    showPreviewDialog()
}
const syncLabels = {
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
    $('#execute-error').textContent = ''
    try {
        const account = state.draft.account
        const result = await api(account ? `players/${state.draft.playerId}/account-commit` : 'execute', state.draft)
        await closePreviewDialog()
        notice(
            `${result.repeated ? '已查询到原请求结果' : '操作已保存'} · UID ${result.playerId}\n${result.message}\n${syncLabels[result.sync] || result.sync}`,
            ['failed', 'pending', 'unknown'].includes(result.sync),
        )
        state.draft = null
        if (account) {
            state.accountProfile = null
            $('#account-editor').hidden = true
            $('#account-editor').reset()
            resetAssetEditor()
        }
        await refresh()
        if (account && state.page === 'players') await loadAssets()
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
async function loadRecords(page = 1) {
    state.recordPage = page
    empty($('#record-list'), '正在读取操作记录…')
    const result = await api(`operations?page=${page}`)
    $('#record-list').replaceChildren(
        ...result.items.map((record) => {
            const row = el('article', 'record'),
                name = el('div'),
                metadata = el('div', 'subtle')
            const accountLabel = {
                'account-edit': '修改玩家资料',
                'account-restore': '恢复个人存档',
                'account-asset': '修改存档资产',
            }[record.command]
            name.append(
                el(
                    'strong',
                    '',
                    `${accountLabel || `/${record.command} ${record.args.join(' ')}`} · UID ${record.player_id}`,
                ),
            )
            if (['account-edit', 'account-asset'].includes(record.command))
                name.append(el('small', 'subtle', record.args.join(' ')))
            metadata.textContent = `${new Date(record.created_at).toLocaleString('zh-CN')} · ${record.mode === 'online' ? '在线' : '离线'} · ${record.request_id}`
            row.append(
                name,
                el(
                    'span',
                    `badge${record.result.persisted ? '' : ' warning'}`,
                    record.result.persisted ? '已保存' : '未提交',
                ),
                metadata,
                el('pre', '', `${record.result.message}\n${syncLabels[record.result.sync] || record.result.sync}`),
            )
            return row
        }),
    )
    if (!result.items.length) empty($('#record-list'), '还没有操作记录。每次执行的结果都会保存在这里。')
    paginate($('#record-pages'), result, 20, loadRecords)
}
async function enterWorkspace(csrf) {
    state.csrf = csrf
    $('#login-screen').hidden = true
    $('#workspace').hidden = false
    state.commands = (await api('commands')).items
    $('#command-select').replaceChildren(
        ...state.commands.map((command) => {
            const option = el('option', '', command.label)
            option.value = command.name
            return option
        }),
    )
    renderCommand()
    renderPlayer()
    await navigate(location.hash.slice(1) || 'overview')
    await refresh()
}
$('#login-form').addEventListener('submit', async (event) => {
    event.preventDefault()
    const submit = event.submitter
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
    try {
        await api('logout', {})
        loggedOut()
    } catch (error) {
        showError(error)
    }
})
for (const node of document.querySelectorAll('[data-page], [data-go]'))
    node.addEventListener('click', () => navigate(node.dataset.page || node.dataset.go).catch(showError))
$('#choose-player').addEventListener('click', () => navigate('players').catch(showError))
$('#overview-player').addEventListener('click', () => navigate('players').catch(showError))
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
$('#edit-player').addEventListener('click', () =>
    accountTask(async (id) => {
        const profile = await api(`players/${id}/profile`)
        if (state.player?.id !== id) return
        if (profile.online) throw new Error('玩家已上线，请退出游戏后编辑。')
        state.accountProfile = profile
        for (const [key, value] of Object.entries(profile.values))
            $('#account-editor').elements[key].value = String(value)
        $('#account-editor').elements.level.max = String(profile.maxLevel)
        $('#account-editor').hidden = false
        $('#account-editor').elements.name.focus()
    }),
)
$('#cancel-editor').addEventListener('click', () => {
    $('#account-editor').hidden = true
    state.accountProfile = null
})
$('#account-editor').elements.level.addEventListener('change', () => {
    $('#account-editor').elements.experience.value = '0'
})
$('#account-editor').addEventListener('submit', (event) => {
    event.preventDefault()
    void accountTask(async (id) => {
        const profile = state.accountProfile
        if (!profile || profile.playerId !== id) throw new Error('请重新读取玩家资料。')
        const changes = {}
        for (const [key, value] of new FormData($('#account-editor'))) {
            const parsed = ['name', 'sign'].includes(key) ? value : Number(value)
            if (parsed !== profile.values[key]) changes[key] = parsed
        }
        await accountPreview(id, 'edit', { version: profile.version, changes })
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
$('#backup-file').addEventListener('change', () => {
    const file = $('#backup-file').files[0]
    if (!file) return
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
$('#download-rollback').addEventListener('click', () => {
    if (!state.rollbackBackup) return
    downloadBackup(state.rollbackBackup, state.draft?.accountKind === 'asset' ? 'before-change' : 'before-restore')
    $('#risk-check').disabled = false
    $('#execute-button').disabled = false
})
for (const node of document.querySelectorAll('[data-asset-kind]'))
    node.addEventListener('click', () => {
        state.assetKind = node.dataset.assetKind
        $('#asset-search').reset()
        resetAssetEditor()
        loadAssets().catch(assetError)
    })
$('#asset-search').addEventListener('submit', (event) => {
    event.preventDefault()
    resetAssetEditor()
    loadAssets().catch(assetError)
})
$('#asset-editor').addEventListener('submit', (event) => {
    event.preventDefault()
    void previewAsset('update')
})
$('#asset-delete').addEventListener('click', () => {
    void previewAsset('delete')
})
$('#asset-close').addEventListener('click', resetAssetEditor)
$('#resource-search').addEventListener('submit', (event) => {
    event.preventDefault()
    loadResources().catch(showError)
})
$('#resource-search select[name="type"]').addEventListener('change', () => {
    state.resource = null
    resetPetAppearance()
    $('#resource-choice').textContent = '未选择资源'
    loadResources().catch(showError)
})
$('#resource-search select[name="category"]').addEventListener('change', () => {
    state.resource = null
    resetPetAppearance()
    $('#resource-choice').textContent = '未选择资源'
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
    preview('give', args, `发放 ${state.resource.name}${specialLabel} × ${$('#quantity').value}`).catch(showError)
})
$('#command-select').addEventListener('change', renderCommand)
$('#command-form').addEventListener('submit', (event) => {
    event.preventDefault()
    const args = [...$('#command-arguments').querySelectorAll('input')]
        .map((input) => input.value.trim())
        .filter(Boolean)
    preview($('#command-select').value, args).catch(showError)
})
$('#terminal-form').addEventListener('submit', (event) => {
    event.preventDefault()
    const [command, ...args] = new FormData(event.currentTarget).get('command').trim().split(/\s+/)
    preview(command, args).catch(showError)
})
$('#execute-form').addEventListener('submit', execute)
$('#cancel-preview').addEventListener('click', () => {
    if (!state.busy) {
        state.draft = null
        void closePreviewDialog()
    }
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
}
