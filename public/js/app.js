/* Liberty State RP — client helpers */
(function () {
  'use strict';

  /* Подтверждения */
  document.addEventListener('submit', function (e) {
    const form = e.target;
    if (form.dataset && form.dataset.confirm) {
      if (!window.confirm(form.dataset.confirm)) {
        e.preventDefault();
      }
    }
  });

  /* Форма ввода текста с bb-кодами */
  function initEditors() {
    document.querySelectorAll('.editor-toolbar').forEach(function (toolbar) {
      if (toolbar.dataset.ready) return;
      toolbar.dataset.ready = '1';
      const field = toolbar.closest('.field');
      const textarea = field ? field.querySelector('textarea') : null;
      if (!textarea) return;

      toolbar.addEventListener('click', function (e) {
        const btn = e.target.closest('button');
        if (!btn) return;
        e.preventDefault();

        if (btn.dataset.insert) {
          insert(btn.dataset.insert);
          return;
        }
        const open = btn.dataset.wrap;
        const close = btn.dataset.close || '';
        if (!open) return;

        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;
        const selected = textarea.value.slice(start, end);
        textarea.value =
          textarea.value.slice(0, start) + open + selected + close + textarea.value.slice(end);
        const pos = start + open.length + selected.length;
        textarea.focus();
        textarea.setSelectionRange(pos, pos);
      });

      function insert(text) {
        const start = textarea.selectionStart;
        textarea.value = textarea.value.slice(0, start) + text + textarea.value.slice(start);
        textarea.focus();
        const pos = start + text.length;
        textarea.setSelectionRange(pos, pos);
      }
    });
  }

  document.addEventListener('editor:init', initEditors);
  document.addEventListener('DOMContentLoaded', initEditors);
  if (document.readyState !== 'loading') initEditors();

  /* Быстрая палитра префиксов */
  const palette = document.getElementById('prefixPalette');
  if (palette) {
    palette.addEventListener('click', function (e) {
      const chip = e.target.closest('[data-prefix-id]');
      if (!chip) return;
      const select = document.getElementById('prefixSelect');
      if (!select) return;
      const id = chip.dataset.prefixId;
      select.value = select.value === id ? '' : id;
      select.dispatchEvent(new Event('change'));
      palette.querySelectorAll('.palette-chip').forEach(function (c) {
        c.classList.toggle('selected', c.dataset.prefixId === select.value);
      });
    });
    const sel = document.getElementById('prefixSelect');
    if (sel) {
      const sync = function () {
        palette.querySelectorAll('.palette-chip').forEach(function (c) {
          c.classList.toggle('selected', c.dataset.prefixId === sel.value);
        });
      };
      sel.addEventListener('change', sync);
      sync();
    }
  }

  /* Превью префикса в форме темы */
  const prefixSelect = document.getElementById('prefixSelect');
  const preview = document.getElementById('prefixPreview');
  if (prefixSelect && preview) {
    const update = function () {
      const opt = prefixSelect.options[prefixSelect.selectedIndex];
      if (!opt || !opt.value) {
        preview.innerHTML = '';
        return;
      }
      const color = opt.dataset.color || '#3b82f6';
      const textColor = opt.dataset.text || '#fff';
      preview.innerHTML =
        '<span class="prefix lg" style="background:' +
        color +
        ';color:' +
        textColor +
        '">' +
        opt.textContent +
        '</span>';
    };
    prefixSelect.addEventListener('change', update);
    update();
  }

  /* Управление правами роли */
  const pAll = document.getElementById('permAll');
  const pNone = document.getElementById('permNone');
  if (pAll) {
    pAll.addEventListener('click', function () {
      document.querySelectorAll('input[name="perms"]').forEach(function (i) {
        i.checked = true;
      });
    });
  }
  if (pNone) {
    pNone.addEventListener('click', function () {
      document.querySelectorAll('input[name="perms"]').forEach(function (i) {
        i.checked = false;
      });
    });
  }
  document.querySelectorAll('[data-group-toggle]').forEach(function (btn) {
    btn.addEventListener('click', function (e) {
      e.preventDefault();
      const group = btn.dataset.groupToggle;
      const boxes = Array.from(
        document.querySelectorAll('input[name="perms"][data-group="' + group + '"]'),
      );
      const allOn = boxes.every(function (b) {
        return b.checked;
      });
      boxes.forEach(function (b) {
        b.checked = !allOn;
      });
    });
  });

  /* «＋ Подраздел» — заполняет родителя в форме создания */
  document.querySelectorAll('[data-parent-pick]').forEach(function (link) {
    link.addEventListener('click', function (e) {
      e.preventDefault();
      const id = link.dataset.parentPick;
      const form = document.querySelector('form[action="/admin/categories"]');
      if (!form) return;
      const select = form.querySelector('select[name="parent_id"]');
      if (select) select.value = id;
      form.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const nameInput = form.querySelector('input[name="name"]');
      if (nameInput) nameInput.focus();
    });
  });

  /* Плавное появление flash */
  document.querySelectorAll('.flash').forEach(function (el) {
    setTimeout(function () {
      el.style.transition = 'opacity .4s';
      el.style.opacity = '.85';
    }, 5000);
  });
})();
