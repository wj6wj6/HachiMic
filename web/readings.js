import { $, $$, api, dialog, escape, icon, notify } from './ui.js'

// Entries change only what the model says. Scripts, captions and history keep the written text.
export async function readings() {
  let data
  try {
    data = await api('readings', {})
  } catch (error) {
    return notify(error.message)
  }
  const modal = dialog('读音表', `
    <p>把常念错的字换成同音字，每次配音自动替换。只影响朗读，文稿和字幕不变。</p>
    <div id="reading-rows"></div>
    <button class="quiet" id="add-reading">${icon('plus', 17)}加一条</button>
    <label class="reading-option"><input type="checkbox" id="simplify" ${data.simplify ? 'checked' : ''}>
      <span>繁体按简体朗读<small>繁体字常念错时建议打开</small></span></label>
    <div class="actions end"><button class="primary" id="save-readings">保存</button></div>`)
  const rows = $('#reading-rows', modal)

  function add(item = { from: '', to: '' }) {
    const row = document.createElement('div')
    row.className = 'reading-row'
    row.innerHTML = `<input class="written" maxlength="20" aria-label="原文" placeholder="原文，如 茈" value="${escape(item.from)}">
      ${icon('arrow-right', 17)}
      <input class="spoken" maxlength="40" aria-label="读作" placeholder="读作，如 紫" value="${escape(item.to)}">
      <button class="tool" aria-label="删除这条" title="删除这条">${icon('x', 17)}</button>`
    $('button', row).onclick = () => {
      row.remove()
      if (!rows.children.length) add()
    }
    rows.append(row)
    return row
  }

  data.items.forEach(add)
  if (!data.items.length) add()
  $('#add-reading', modal).onclick = () => $('.written', add()).focus()
  $('#save-readings', modal).onclick = async event => {
    const button = event.currentTarget
    const items = $$('.reading-row', rows)
      .map(row => ({ from: $('.written', row).value.trim(), to: $('.spoken', row).value.trim() }))
      .filter(item => item.from || item.to)
    button.disabled = true
    try {
      await api('readings', { simplify: $('#simplify', modal).checked, items })
      modal.close()
      notify('读音表已保存，重新配音后生效')
    } catch (error) {
      button.disabled = false
      notify(error.message)
    }
  }
}
