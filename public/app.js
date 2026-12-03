(function () {
  'use strict';

  var root = document.documentElement;
  var sidebar = document.getElementById('sidebar');
  var mobileQuery = window.matchMedia('(max-width: 899px)');

  /* ---------------------------------------------------------------- */
  /* Theme                                                             */
  /* ---------------------------------------------------------------- */

  var themeButton = document.querySelector('[data-theme-toggle]');
  var themeLabel = document.querySelector('[data-theme-label]');
  var THEMES = ['system', 'light', 'dark'];
  var THEME_NAMES = { system: 'System theme', light: 'Light theme', dark: 'Dark theme' };

  function currentTheme() {
    return root.dataset.theme === 'light' || root.dataset.theme === 'dark'
      ? root.dataset.theme
      : 'system';
  }

  function applyThemeLabel() {
    var theme = currentTheme();
    if (themeLabel) themeLabel.textContent = THEME_NAMES[theme];
    if (themeButton) {
      themeButton.setAttribute('aria-label', THEME_NAMES[theme] + '. Change color theme.');
      themeButton.setAttribute('title', THEME_NAMES[theme] + '. Change color theme.');
    }
  }

  if (themeButton) {
    applyThemeLabel();
    themeButton.addEventListener('click', function () {
      var next = THEMES[(THEMES.indexOf(currentTheme()) + 1) % THEMES.length];
      if (next === 'system') {
        delete root.dataset.theme;
      } else {
        root.dataset.theme = next;
      }
      try {
        localStorage.setItem('crate-theme', next);
      } catch (error) {
        // Ignore storage errors.
      }
      applyThemeLabel();
    });
  }

  /* ---------------------------------------------------------------- */
  /* Sidebar collapse (desktop)                                        */
  /* ---------------------------------------------------------------- */

  var collapseButton = document.querySelector('[data-sidebar-toggle]');

  function syncCollapseButton() {
    if (!collapseButton) return;
    var collapsed = root.dataset.sidebar === 'collapsed';
    collapseButton.setAttribute('aria-expanded', String(!collapsed));
    var label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
    collapseButton.setAttribute('aria-label', label);
    collapseButton.setAttribute('title', label);
  }

  if (collapseButton) {
    syncCollapseButton();
    collapseButton.addEventListener('click', function () {
      var collapsed = root.dataset.sidebar === 'collapsed';
      if (collapsed) {
        delete root.dataset.sidebar;
      } else {
        root.dataset.sidebar = 'collapsed';
      }
      try {
        localStorage.setItem('crate-sidebar', collapsed ? 'expanded' : 'collapsed');
      } catch (error) {
        // Ignore storage errors.
      }
      syncCollapseButton();
    });
  }

  /* ---------------------------------------------------------------- */
  /* Mobile drawer                                                     */
  /* ---------------------------------------------------------------- */

  var drawerButtons = Array.prototype.slice.call(
    document.querySelectorAll('[data-drawer-open]'),
  );
  var drawerCloseButtons = Array.prototype.slice.call(
    document.querySelectorAll('[data-drawer-close]'),
  );
  var lastFocus = null;

  function setDrawer(open, restoreFocus) {
    document.body.classList.toggle('drawer-open', open);
    drawerButtons.forEach(function (button) {
      button.setAttribute('aria-expanded', String(open));
    });
    if (sidebar) {
      if (mobileQuery.matches) {
        sidebar.inert = !open;
      } else {
        sidebar.inert = false;
      }
    }
    if (open) {
      lastFocus = document.activeElement;
      var closeButton = sidebar ? sidebar.querySelector('.sidebar-close') : null;
      if (closeButton) closeButton.focus();
    } else if (restoreFocus && lastFocus && typeof lastFocus.focus === 'function') {
      lastFocus.focus();
    }
  }

  drawerButtons.forEach(function (button) {
    button.addEventListener('click', function () {
      setDrawer(true, false);
    });
  });

  drawerCloseButtons.forEach(function (button) {
    button.addEventListener('click', function () {
      setDrawer(false, true);
    });
  });

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && document.body.classList.contains('drawer-open')) {
      setDrawer(false, true);
    }
    if (
      event.key !== 'Tab' ||
      !document.body.classList.contains('drawer-open') ||
      !sidebar
    ) {
      return;
    }
    var focusable = Array.prototype.filter.call(
      sidebar.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
      function (element) {
        return element.getClientRects().length > 0;
      },
    );
    if (!focusable.length) return;
    var first = focusable[0];
    var last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  function syncDrawerMode() {
    if (!sidebar) return;
    if (mobileQuery.matches) {
      if (!document.body.classList.contains('drawer-open')) sidebar.inert = true;
    } else {
      document.body.classList.remove('drawer-open');
      sidebar.inert = false;
      drawerButtons.forEach(function (button) {
        button.setAttribute('aria-expanded', 'false');
      });
    }
  }

  syncDrawerMode();
  if (typeof mobileQuery.addEventListener === 'function') {
    mobileQuery.addEventListener('change', syncDrawerMode);
  } else if (typeof mobileQuery.addListener === 'function') {
    mobileQuery.addListener(syncDrawerMode);
  }

  /* ---------------------------------------------------------------- */
  /* Sort selects                                                      */
  /* ---------------------------------------------------------------- */

  document.querySelectorAll('[data-auto-submit]').forEach(function (select) {
    select.addEventListener('change', function () {
      var form = select.closest('form');
      if (!form) return;
      if (typeof form.requestSubmit === 'function') form.requestSubmit();
      else form.submit();
    });
  });

  /* ---------------------------------------------------------------- */
  /* Local timestamps                                                  */
  /* ---------------------------------------------------------------- */

  document.querySelectorAll('[data-unix-timestamp]').forEach(function (element) {
    var seconds = Number(element.getAttribute('data-unix-timestamp'));
    if (!Number.isFinite(seconds) || seconds <= 0) return;
    var date = new Date(seconds * 1000);
    if (Number.isNaN(date.getTime())) return;

    var options = { year: 'numeric', month: 'short', day: 'numeric' };
    if (element.getAttribute('data-local-format') === 'datetime') {
      options.hour = '2-digit';
      options.minute = '2-digit';
      options.hourCycle = 'h23';
    }

    try {
      // Undefined locale and no timeZone option = the visitor's own settings.
      element.textContent = new Intl.DateTimeFormat(undefined, options).format(date);
    } catch (error) {
      // Keep the server-rendered fallback.
    }
  });

  /* ---------------------------------------------------------------- */
  /* BPM detection status                                              */
  /* ---------------------------------------------------------------- */

  var bpmStatus = document.querySelector('[data-bpm-status-url]');
  if (bpmStatus) {
    var bpmStatusUrl = bpmStatus.getAttribute('data-bpm-status-url');
    var bpmAttempts = 0;

    function pollBpmStatus() {
      bpmAttempts += 1;
      if (bpmAttempts > 120) return;
      fetch(bpmStatusUrl, {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
      })
        .then(function (response) {
          if (!response.ok) throw new Error('status ' + response.status);
          return response.json();
        })
        .then(function (payload) {
          if (payload && payload.pending === 0) {
            window.location.reload();
            return;
          }
          window.setTimeout(pollBpmStatus, 2500);
        })
        .catch(function () {
          window.setTimeout(pollBpmStatus, 5000);
        });
    }

    window.setTimeout(pollBpmStatus, 1500);
  }

  /* ---------------------------------------------------------------- */
  /* Download confirmation                                             */
  /* ---------------------------------------------------------------- */

  var downloadLinks = Array.prototype.slice.call(
    document.querySelectorAll('[data-download]'),
  );
  var downloadStatus = document.querySelector('[data-download-status]');
  var DOWNLOAD_CONFIRMATION = 'Saved';

  downloadLinks.forEach(function (link) {
    var label = link.querySelector('[data-download-label]');
    if (!label) return;

    var downloadIcon = link.querySelector('[data-download-icon]');
    var checkIcon = link.querySelector('[data-download-check]');

    link.addEventListener('click', function () {
      // A download link starts a file transfer without navigating, so this
      // state stays until the page is reloaded. Restart the pulse if the link
      // is clicked again while it is already saved.
      link.classList.remove('is-downloaded');
      void link.offsetWidth;
      link.classList.add('is-downloaded');
      label.textContent = DOWNLOAD_CONFIRMATION;
      if (downloadIcon) downloadIcon.hidden = true;
      if (checkIcon) checkIcon.hidden = false;

      if (downloadStatus && !link.closest('[aria-live]')) {
        downloadStatus.textContent = '';
        window.setTimeout(function () {
          downloadStatus.textContent = DOWNLOAD_CONFIRMATION;
        }, 50);
      }
    });
  });

  /* ---------------------------------------------------------------- */
  /* Similar-track confirmations                                       */
  /* ---------------------------------------------------------------- */

  var confirmDialog = document.querySelector('[data-confirm-dialog]');
  if (confirmDialog && typeof confirmDialog.showModal === 'function') {
    var confirmTitle = confirmDialog.querySelector('[data-confirm-dialog-title]');
    var confirmText = confirmDialog.querySelector('[data-confirm-dialog-text]');
    var confirmNote = confirmDialog.querySelector('[data-confirm-dialog-note]');
    var confirmSubmit = confirmDialog.querySelector('[data-confirm-submit]');
    var pendingConfirmForm = null;

    function openConfirmDialog(form, options) {
      pendingConfirmForm = form;
      confirmTitle.textContent = options.title;
      confirmText.textContent = options.text;
      confirmNote.textContent = options.note || '';
      confirmNote.hidden = !options.note;
      confirmSubmit.textContent = options.label || 'Continue';
      confirmSubmit.className = options.danger
        ? 'button button--danger'
        : 'button button--primary';
      confirmSubmit.disabled = !options.enabled;
      confirmDialog.showModal();
    }

    confirmDialog.addEventListener('close', function () {
      pendingConfirmForm = null;
    });

    confirmSubmit.addEventListener('click', function () {
      if (!pendingConfirmForm) return;
      var form = pendingConfirmForm;
      var confirmation = form.querySelector('[name="confirm"]');
      if (confirmation) confirmation.value = 'yes';
      pendingConfirmForm = null;
      confirmDialog.close();
      form.submit();
    });

    Array.prototype.forEach.call(
      document.querySelectorAll('[data-merge-pair]'),
      function (button) {
        button.addEventListener('click', function (event) {
          event.preventDefault();
          var keepTitle = button.getAttribute('data-keep-title');
          var removeTitle = button.getAttribute('data-remove-title');
          var score = button.getAttribute('data-score');
          openConfirmDialog(button.form, {
            title: 'Merge these tracks?',
            text:
              '"' +
              removeTitle +
              '" will be removed. Its downloads and metadata are added to "' +
              keepTitle +
              '".',
            note: score + '% similar. The older track is kept.',
            label: 'Merge',
            danger: true,
            enabled: true,
          });
        });
      },
    );

    Array.prototype.forEach.call(
      document.querySelectorAll('[data-ignore-pair]'),
      function (button) {
        button.addEventListener('click', function (event) {
          event.preventDefault();
          var titleA = button.getAttribute('data-title-a');
          var titleB = button.getAttribute('data-title-b');
          openConfirmDialog(button.form, {
            title: 'Hide this match?',
            text:
              '"' +
              titleA +
              '" and "' +
              titleB +
              '" will no longer appear together in Similar. ' +
              'Neither track or file is changed.',
            note: 'This only hides the match; downloads and files stay untouched.',
            label: 'Hide match',
            danger: false,
            enabled: true,
          });
        });
      },
    );

    Array.prototype.forEach.call(
      document.querySelectorAll('[data-delete-set]'),
      function (form) {
        var button = form.querySelector('button[type="submit"]');
        if (!button) return;
        button.addEventListener('click', function (event) {
          event.preventDefault();
          var name = form.getAttribute('data-set-name') || 'this set';
          openConfirmDialog(form, {
            title: 'Delete this set?',
            text:
              '"' +
              name +
              '" will be removed. The tracks and audio files stay in the library.',
            note: 'Only the set and its track order are deleted.',
            label: 'Delete set',
            danger: true,
            enabled: true,
          });
        });
      },
    );

    var mergeAllButton = document.querySelector('[data-merge-all]');
    if (mergeAllButton) {
      mergeAllButton.addEventListener('click', function (event) {
        event.preventDefault();
        var pairs = Number(mergeAllButton.getAttribute('data-exact-pairs')) || 0;
        var removals = Number(mergeAllButton.getAttribute('data-exact-removals')) || 0;
        var text;
        if (removals > 0) {
          text =
            'Only pairs with a 100% match are merged. ' +
            pairs +
            (pairs === 1 ? ' pair qualifies; ' : ' pairs qualify; ') +
            removals +
            (removals === 1
              ? ' duplicate track will be removed.'
              : ' duplicate tracks will be removed.');
        } else {
          text =
            'Only pairs with a 100% match are merged. ' +
            'There are currently no 100% matches.';
        }
        openConfirmDialog(mergeAllButton.form, {
          title: 'Merge all exact matches?',
          text: text,
          note:
            removals > 0
              ? 'The oldest track in each group is kept. Pairs below 100% stay untouched.'
              : 'Nothing will be removed.',
          label: 'Merge',
          danger: true,
          enabled: removals > 0,
        });
      });
    }
  }

  /* ---------------------------------------------------------------- */
  /* Multi-select and batched download                                 */
  /* ---------------------------------------------------------------- */

  var trackRows = Array.prototype.slice.call(document.querySelectorAll('[data-track-row]'));
  if (trackRows.length) {
    var bulkBar = document.querySelector('[data-bulk-bar]');
    var bulkCount = document.querySelector('[data-bulk-count]');
    var bulkDownload = document.querySelector('[data-bulk-download]');
    var bulkDownloadLabel = bulkDownload
      ? bulkDownload.querySelector('[data-download-label]')
      : null;
    var bulkDownloadIcon = bulkDownload
      ? bulkDownload.querySelector('[data-download-icon]')
      : null;
    var bulkDownloadCheck = bulkDownload
      ? bulkDownload.querySelector('[data-download-check]')
      : null;
    var bulkClear = document.querySelector('[data-bulk-clear]');
    var selectionHint = document.querySelector('[data-selection-hint]');
    var selectedTracks = new Set();
    var bulkLimit = Number(bulkBar && bulkBar.getAttribute('data-bulk-limit')) || 0;

    function syncBulkBar() {
      var ids = Array.from(selectedTracks);
      trackRows.forEach(function (row) {
        var id = row.getAttribute('data-track-id');
        var isSelected = selectedTracks.has(id);
        row.classList.toggle('is-selected', isSelected);
      });
      if (bulkBar) bulkBar.hidden = ids.length === 0;
      if (bulkCount) bulkCount.textContent = String(ids.length);
      if (bulkDownload) {
        // A changed selection is a new download, so drop the saved state.
        if (bulkDownload.classList.contains('is-downloaded')) {
          bulkDownload.classList.remove('is-downloaded');
          if (bulkDownloadIcon) bulkDownloadIcon.hidden = false;
          if (bulkDownloadCheck) bulkDownloadCheck.hidden = true;
        }
        bulkDownload.href = '/tracks/bulk-download?ids=' + encodeURIComponent(ids.join(','));
        var downloadLabel =
          ids.length === 1 ? 'Download 1 file' : 'Download ' + ids.length + ' files';
        if (bulkDownloadLabel) bulkDownloadLabel.textContent = downloadLabel;
        else bulkDownload.textContent = downloadLabel;
      }
      if (selectionHint) {
        selectionHint.textContent =
          bulkLimit > 0 && ids.length >= bulkLimit
            ? 'Up to ' + bulkLimit + ' files can be downloaded at once.'
            : 'Shift-click to select.';
      }
    }

    function setTrackSelected(id, selected) {
      if (selected && bulkLimit > 0 && selectedTracks.size >= bulkLimit) {
        // Keep the link in step with the server limit instead of sending a
        // selection that would come back as a 400 and drop the selection.
        syncBulkBar();
        return;
      }
      if (selected) selectedTracks.add(id);
      else selectedTracks.delete(id);
      syncBulkBar();
    }

    trackRows.forEach(function (row) {
      var id = row.getAttribute('data-track-id');
      row.addEventListener(
        'mousedown',
        function (event) {
          if (!event.shiftKey) return;
          // Stop the browser from starting a text selection when Shift is held.
          event.preventDefault();
        },
        true,
      );
      row.addEventListener(
        'click',
        function (event) {
          if (!event.shiftKey) return;
          event.preventDefault();
          event.stopPropagation();
          if (window.getSelection) {
            var selection = window.getSelection();
            if (selection && selection.removeAllRanges) selection.removeAllRanges();
          }
          setTrackSelected(id, !selectedTracks.has(id));
        },
        true,
      );
    });

    if (bulkClear) {
      bulkClear.addEventListener('click', function () {
        selectedTracks.clear();
        syncBulkBar();
      });
    }

    syncBulkBar();
  }

  /* ---------------------------------------------------------------- */
  /* Multi-file uploads with per-file progress                         */
  /* ---------------------------------------------------------------- */

  var uploadForm = document.querySelector('[data-upload-form]');
  var fileInput = uploadForm ? uploadForm.querySelector('[data-file-input]') : null;

  if (uploadForm && fileInput) {
    var dropzone = uploadForm.querySelector('[data-dropzone]');
    var fileLabel = dropzone ? dropzone.querySelector('[data-file-name]') : null;
    var tagFields = uploadForm.querySelector('[data-tag-fields]');
    var multiHint = uploadForm.querySelector('[data-multi-hint]');
    var submitButton = uploadForm.querySelector('[data-upload-submit]');
    var submitLabel = uploadForm.querySelector('[data-upload-submit-label]');
    var submitSpinner = uploadForm.querySelector('[data-upload-spinner]');
    var submitIcon = uploadForm.querySelector('[data-upload-submit-icon]');
    var csrfInput = uploadForm.querySelector('input[name="_csrf"]');
    var selectionPanel = uploadForm.querySelector('[data-upload-selection]');
    var selectionTitle = uploadForm.querySelector('[data-upload-selection-title]');
    var selectionList = uploadForm.querySelector('[data-upload-selection-list]');
    var selectionSummary = uploadForm.querySelector('[data-upload-selection-summary]');
    var selectionNote = uploadForm.querySelector('[data-upload-selection-note]');
    var selectionClear = uploadForm.querySelector('[data-upload-clear]');
    var selectionItems = [];
    var uploading = false;
    var syncingInput = false;
    var maxFiles = Math.max(
      1,
      Number.parseInt(uploadForm.getAttribute('data-max-files'), 10) || 1,
    );
    var chunkSize = Math.max(
      0,
      Number.parseInt(uploadForm.getAttribute('data-chunk-size'), 10) || 0,
    );

    function fileKey(file) {
      return file.name + '\u0000' + file.size + '\u0000' + file.lastModified;
    }

    function formatSize(bytes) {
      if (bytes < 1024) return bytes + ' B';
      var units = ['KB', 'MB', 'GB'];
      var amount = bytes / 1024;
      var unit = 0;
      while (amount >= 1024 && unit < units.length - 1) {
        amount /= 1024;
        unit += 1;
      }
      return (amount >= 100 ? Math.round(amount) : amount.toFixed(1)) + ' ' + units[unit];
    }

    function pendingItems() {
      return selectionItems.filter(function (item) {
        return item.status === 'pending';
      });
    }

    function setInputFiles(files) {
      // Only not-yet-uploaded files belong in the real file input. Keeping it
      // in sync preserves native validation and the no-JS form fallback.
      if (typeof DataTransfer === 'function') {
        try {
          var transfer = new DataTransfer();
          files.forEach(function (file) {
            transfer.items.add(file);
          });
          syncingInput = true;
          fileInput.files = transfer.files;
        } catch (error) {
          // pending items remain the source of truth for AJAX uploads.
        } finally {
          syncingInput = false;
        }
      }
      fileInput.required = files.length === 0;
    }

    function updateTagFields() {
      var multiple = pendingItems().length > 1;
      if (tagFields) tagFields.disabled = uploading || multiple;
      if (multiHint) multiHint.hidden = !multiple;
    }

    function setSubmitBusy(busy, label) {
      if (submitButton) {
        submitButton.setAttribute('aria-busy', String(busy));
      }
      if (submitSpinner) submitSpinner.hidden = !busy;
      if (submitIcon) submitIcon.hidden = busy;
      if (submitLabel) submitLabel.textContent = label || (busy ? 'Uploading…' : 'Add to crate');
    }

    function resultSummary() {
      var added = 0;
      var duplicates = 0;
      var failed = 0;
      selectionItems.forEach(function (item) {
        if (item.status === 'done') added += 1;
        else if (item.status === 'duplicate') duplicates += 1;
        else if (item.status === 'error') failed += 1;
      });
      var parts = [];
      if (added) parts.push(added + (added === 1 ? ' file added' : ' files added'));
      if (duplicates) {
        parts.push(
          duplicates +
            (duplicates === 1
              ? ' file was already in the crate'
              : ' files were already in the crate'),
        );
      }
      if (failed) parts.push(failed + (failed === 1 ? ' file failed' : ' files failed'));
      return parts.length ? parts.join('. ') + '.' : '';
    }

    function syncSelectionState() {
      var pending = pendingItems();
      var total = pending.reduce(function (sum, item) {
        return sum + item.file.size;
      }, 0);

      if (fileLabel) {
        if (pending.length === 0) {
          fileLabel.textContent = 'No files chosen';
        } else if (pending.length === 1) {
          fileLabel.textContent = pending[0].file.name + ', ' + formatSize(pending[0].file.size);
        } else {
          fileLabel.textContent = pending.length + ' files selected, ' + formatSize(total);
        }
      }
      if (dropzone) dropzone.classList.toggle('has-file', pending.length > 0);
      updateTagFields();

      if (selectionPanel) selectionPanel.hidden = selectionItems.length === 0;
      if (selectionTitle) {
        selectionTitle.textContent = uploading
          ? 'Uploading files'
          : pending.length === 0 && selectionItems.length > 0
            ? 'Upload results'
            : 'Selected for upload';
      }
      if (selectionClear) {
        selectionClear.hidden = uploading || selectionItems.length === 0;
        selectionClear.textContent =
          pending.length === 0 && selectionItems.length > 0 ? 'Clear results' : 'Clear all';
      }
      if (selectionSummary && !uploading) {
        if (pending.length > 0) {
          selectionSummary.textContent =
            pending.length + ' of ' + maxFiles + ' files, ' + formatSize(total);
        } else {
          selectionSummary.textContent = resultSummary();
        }
      }
      if (submitButton) submitButton.disabled = uploading || pending.length === 0;
      setInputFiles(
        pending.map(function (item) {
          return item.file;
        }),
      );
    }

    function applyItemState(item) {
      if (!item.element) return;
      var status = item.status;
      item.element.classList.toggle('is-uploading', status === 'uploading');
      item.element.classList.toggle('is-done', status === 'done' || status === 'duplicate');
      item.element.classList.toggle('is-error', status === 'error');

      if (item.statusEl) {
        item.statusEl.hidden = status === 'pending';
        if (status === 'uploading') {
          if (item.retrying) {
            item.statusEl.textContent = 'Retrying ' + (item.attempt || 2) + ' of 3…';
          } else {
            item.statusEl.textContent = item.processing
              ? 'Processing'
              : 'Uploading ' + Math.round(item.progress) + '%';
          }
        } else if (status === 'done') {
          item.statusEl.textContent = 'Added';
        } else if (status === 'duplicate') {
          item.statusEl.textContent = 'Already in crate';
        } else if (status === 'error') {
          item.statusEl.textContent = 'Failed';
        } else {
          item.statusEl.textContent = '';
        }
      }

      if (item.progressEl) {
        item.progressEl.hidden = status === 'pending' || status === 'error';
        item.progressEl.value =
          status === 'done' || status === 'duplicate' ? 100 : item.progress;
      }

      if (item.linkEl) {
        if (item.trackUrl) {
          item.linkEl.href = item.trackUrl;
          item.linkEl.hidden = false;
        } else {
          item.linkEl.hidden = true;
        }
      }

      if (item.removeEl) {
        item.removeEl.hidden = status === 'uploading' || uploading;
        item.removeEl.disabled = uploading;
        item.removeEl.textContent = status === 'pending' ? 'Remove' : 'Dismiss';
        item.removeEl.setAttribute(
          'aria-label',
          (status === 'pending' ? 'Remove ' : 'Dismiss ') + item.file.name,
        );
      }

      if (item.errorEl) {
        item.errorEl.hidden = !item.error;
        item.errorEl.textContent = item.error || '';
      }
    }

    function renderSelection() {
      if (!selectionList) return;
      selectionList.textContent = '';
      var fragment = document.createDocumentFragment();

      selectionItems.forEach(function (item) {
        var row = document.createElement('li');
        row.className = 'upload-selection-item';

        var head = document.createElement('div');
        head.className = 'upload-item-head';

        var details = document.createElement('div');
        details.className = 'upload-selection-file';
        var name = document.createElement('span');
        name.className = 'upload-selection-name';
        name.textContent = item.file.name;
        var size = document.createElement('span');
        size.className = 'upload-selection-size';
        size.textContent = formatSize(item.file.size);
        details.appendChild(name);
        details.appendChild(size);

        var tools = document.createElement('div');
        tools.className = 'upload-selection-tools';
        var status = document.createElement('span');
        status.className = 'upload-item-status';
        status.hidden = true;
        var link = document.createElement('a');
        link.className = 'upload-item-link';
        link.textContent = 'Open track';
        link.hidden = true;
        var remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'upload-selection-remove';
        remove.textContent = 'Remove';
        remove.addEventListener('click', function () {
          if (uploading) return;
          selectionItems = selectionItems.filter(function (candidate) {
            return candidate !== item;
          });
          if (selectionNote) selectionNote.hidden = true;
          renderSelection();
        });
        tools.appendChild(status);
        tools.appendChild(link);
        tools.appendChild(remove);
        head.appendChild(details);
        head.appendChild(tools);

        var progress = document.createElement('progress');
        progress.className = 'upload-progress';
        progress.max = 100;
        progress.value = 0;
        progress.hidden = true;
        progress.setAttribute('aria-label', 'Upload progress for ' + item.file.name);

        var errorText = document.createElement('p');
        errorText.className = 'upload-item-error';
        errorText.hidden = true;

        row.appendChild(head);
        row.appendChild(progress);
        row.appendChild(errorText);

        item.element = row;
        item.statusEl = status;
        item.linkEl = link;
        item.removeEl = remove;
        item.progressEl = progress;
        item.errorEl = errorText;
        applyItemState(item);
        fragment.appendChild(row);
      });

      selectionList.appendChild(fragment);
      syncSelectionState();
    }

    function addFiles(files) {
      if (!files || !files.length || uploading || fileInput.disabled) return;

      // Starting a new selection after a finished batch clears the old results.
      if (
        selectionItems.some(function (item) {
          return item.status !== 'pending';
        })
      ) {
        selectionItems = [];
      }

      var skipped = 0;
      Array.prototype.slice.call(files).forEach(function (file) {
        var key = fileKey(file);
        if (pendingItems().length >= maxFiles) {
          skipped += 1;
          return;
        }
        var exists = selectionItems.some(function (item) {
          return item.key === key;
        });
        if (exists) return;
        selectionItems.push({
          file: file,
          key: key,
          status: 'pending',
          progress: 0,
          processing: false,
          error: null,
          trackUrl: null,
        });
      });

      if (selectionNote) {
        if (skipped > 0) {
          selectionNote.textContent =
            'Only ' +
            maxFiles +
            ' files can be added at once. ' +
            skipped +
            (skipped === 1 ? ' extra file was skipped.' : ' extra files were skipped.');
          selectionNote.hidden = false;
        } else {
          selectionNote.hidden = true;
        }
      }
      renderSelection();
    }

    function appendCommonFields(target, singleFile) {
      target.append('_csrf', csrfInput ? csrfInput.value : '');
      var uploader = uploadForm.querySelector('input[name="uploader_name"]');
      if (uploader && uploader.value.trim()) {
        target.append('uploader_name', uploader.value.trim());
      }
      if (singleFile) {
        ['title', 'artist', 'album', 'genre'].forEach(function (name) {
          var field = uploadForm.querySelector('[name="' + name + '"]');
          if (field && field.value.trim()) target.append(name, field.value);
        });
      }
    }

    function gatherFields(singleFile) {
      var data = new FormData();
      appendCommonFields(data, singleFile);
      return data;
    }

    function gatherPlainFields(singleFile) {
      var data = new URLSearchParams();
      appendCommonFields(data, singleFile);
      return data;
    }

    function wait(ms) {
      return new Promise(function (resolve) {
        setTimeout(resolve, ms);
      });
    }

    async function postFormJson(url, fields, attempts) {
      var last = null;
      var maxAttempts = attempts || 3;

      for (var attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
          var response = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              Accept: 'application/json',
            },
            body: fields.toString(),
            credentials: 'same-origin',
          });
          var payload = null;
          try {
            payload = await response.json();
          } catch (error) {
            payload = null;
          }

          if (response.ok && payload && payload.ok) {
            return { ok: true, data: payload };
          }

          var retryable = [408, 425, 429, 500, 502, 503, 504].includes(response.status);
          var message =
            payload && payload.error
              ? payload.error
              : 'Upload failed with status ' + response.status + '.';
          if (response.status === 413) {
            retryable = false;
            message =
              'Upload rejected as too large (HTTP 413). Check the Crate limit and any reverse-proxy upload limit.';
          }
          last = { ok: false, error: message, retryable: retryable };
          if (!retryable || attempt === maxAttempts) return last;
        } catch (error) {
          last = { ok: false, error: 'Network error while uploading.', retryable: true };
          if (attempt === maxAttempts) return last;
        }
        await wait(attempt === 1 ? 1000 : 2500);
      }
      return last;
    }

    function uploadOne(item, singleFile) {
      return new Promise(function (resolve) {
        var xhr = new XMLHttpRequest();
        var data = gatherFields(singleFile);
        data.append('audio', item.file, item.file.name);
        xhr.open('POST', '/upload', true);
        xhr.timeout = 6 * 60 * 60 * 1000;
        xhr.setRequestHeader('Accept', 'application/json');
        xhr.upload.addEventListener('progress', function (event) {
          if (!event.lengthComputable) return;
          var percent = Math.max(
            0,
            Math.min(99, Math.round((event.loaded / event.total) * 100)),
          );
          item.retrying = false;
          item.progress = percent;
          item.processing = false;
          applyItemState(item);
        });
        xhr.upload.addEventListener('load', function () {
          item.retrying = false;
          item.progress = 99;
          item.processing = true;
          applyItemState(item);
        });
        xhr.addEventListener('load', function () {
          var payload = null;
          try {
            payload = JSON.parse(xhr.responseText);
          } catch (error) {
            payload = null;
          }
          if (xhr.status >= 200 && xhr.status < 300 && payload && payload.ok) {
            resolve({ ok: true, data: payload });
            return;
          }

          var retryable =
            xhr.status === 0 || [408, 425, 429, 500, 502, 503, 504].includes(xhr.status);
          var message =
            payload && payload.error
              ? payload.error
              : 'Upload failed with status ' + xhr.status + '.';
          if (xhr.status === 413) {
            retryable = false;
            message =
              'Upload rejected as too large (HTTP 413). Check the Crate limit and any reverse-proxy upload limit.';
          }
          resolve({ ok: false, error: message, retryable: retryable });
        });
        xhr.addEventListener('error', function () {
          resolve({ ok: false, error: 'Network error while uploading.', retryable: true });
        });
        xhr.addEventListener('timeout', function () {
          resolve({ ok: false, error: 'The upload timed out.', retryable: true });
        });
        xhr.addEventListener('abort', function () {
          resolve({ ok: false, error: 'Upload cancelled.', retryable: false });
        });
        xhr.send(data);
      });
    }

    function uploadChunk(item, uploadId, index, blob, chunkSize) {
      return new Promise(function (resolve) {
        var xhr = new XMLHttpRequest();
        var data = new FormData();
        data.append('_csrf', csrfInput ? csrfInput.value : '');
        data.append('uploadId', uploadId);
        data.append('index', String(index));
        data.append('chunk', blob, item.file.name + '.part');

        xhr.open('POST', '/upload/chunk', true);
        xhr.timeout = 6 * 60 * 60 * 1000;
        xhr.setRequestHeader('Accept', 'application/json');
        xhr.upload.addEventListener('progress', function (event) {
          if (!event.lengthComputable) return;
          var loaded = index * chunkSize + event.loaded;
          item.retrying = false;
          item.progress = Math.min(98, Math.round((loaded / item.file.size) * 100));
          item.processing = false;
          applyItemState(item);
        });
        xhr.upload.addEventListener('load', function () {
          item.retrying = false;
          item.progress = Math.min(
            98,
            Math.round((((index + 1) * chunkSize) / item.file.size) * 100),
          );
          item.processing = false;
          applyItemState(item);
        });
        xhr.addEventListener('load', function () {
          var payload = null;
          try {
            payload = JSON.parse(xhr.responseText);
          } catch (error) {
            payload = null;
          }
          if (xhr.status >= 200 && xhr.status < 300 && payload && payload.ok) {
            resolve({ ok: true });
            return;
          }

          var retryable =
            xhr.status === 0 || [408, 425, 429, 500, 502, 503, 504].includes(xhr.status);
          var message =
            payload && payload.error
              ? payload.error
              : 'Upload chunk failed with status ' + xhr.status + '.';
          if (xhr.status === 413) {
            retryable = false;
            message =
              'This upload chunk was rejected as too large (HTTP 413). Lower UPLOAD_CHUNK_MB or raise the proxy limit.';
          }
          resolve({ ok: false, error: message, retryable: retryable });
        });
        xhr.addEventListener('error', function () {
          resolve({ ok: false, error: 'Network error while uploading a chunk.', retryable: true });
        });
        xhr.addEventListener('timeout', function () {
          resolve({ ok: false, error: 'The upload chunk timed out.', retryable: true });
        });
        xhr.addEventListener('abort', function () {
          resolve({ ok: false, error: 'Upload cancelled.', retryable: false });
        });
        xhr.send(data);
      });
    }

    async function uploadChunked(item, singleFile) {
      var initFields = new URLSearchParams();
      initFields.append('_csrf', csrfInput ? csrfInput.value : '');
      initFields.append('filename', item.file.name);
      initFields.append('size', String(item.file.size));

      var init = await postFormJson('/upload/init', initFields, 3);
      if (!init.ok) {
        return { ok: false, error: init.error, retryable: false };
      }

      var uploadId = init.data.uploadId;
      var serverChunkSize = Number(init.data.chunkSize) || chunkSize;
      var totalChunks = Number(init.data.totalChunks);
      if (!uploadId || !Number.isFinite(serverChunkSize) || totalChunks <= 0) {
        return { ok: false, error: 'The server returned an invalid chunked upload.', retryable: false };
      }

      for (var index = 0; index < totalChunks; index += 1) {
        var start = index * serverChunkSize;
        var end = Math.min(start + serverChunkSize, item.file.size);
        var blob = item.file.slice(start, end);
        var chunkResult = null;

        for (var attempt = 1; attempt <= 3; attempt += 1) {
          item.attempt = attempt;
          item.retrying = attempt > 1;
          if (attempt > 1) {
            item.progress = Math.min(98, Math.round((start / item.file.size) * 100));
            item.processing = false;
            applyItemState(item);
            await wait(attempt === 2 ? 1000 : 2500);
          }

          chunkResult = await uploadChunk(item, uploadId, index, blob, serverChunkSize);
          if (chunkResult.ok || !chunkResult.retryable || attempt === 3) break;
        }

        if (!chunkResult || !chunkResult.ok) {
          return {
            ok: false,
            error: chunkResult ? chunkResult.error : 'The upload chunk failed.',
            retryable: false,
          };
        }
      }

      item.retrying = false;
      item.progress = 99;
      item.processing = true;
      applyItemState(item);

      var completeFields = gatherPlainFields(singleFile);
      completeFields.append('uploadId', uploadId);
      var complete = await postFormJson('/upload/complete', completeFields, 3);
      return complete.ok
        ? complete
        : { ok: false, error: complete.error, retryable: false };
    }

    function uploadAttempt(item, singleFile) {
      if (chunkSize > 0 && item.file.size > chunkSize) {
        return uploadChunked(item, singleFile);
      }
      return uploadOne(item, singleFile);
    }

    async function runUploads(items) {
      uploading = true;
      setSubmitBusy(true, 'Uploading 1 of ' + items.length + '…');
      if (selectionNote) selectionNote.hidden = true;
      items.forEach(function (item) {
        item.status = 'uploading';
        item.progress = 0;
        item.processing = false;
        item.retrying = false;
        item.attempt = 1;
        item.error = null;
        item.trackUrl = null;
        applyItemState(item);
      });
      syncSelectionState();
      if (selectionPanel && typeof selectionPanel.scrollIntoView === 'function') {
        selectionPanel.scrollIntoView({ block: 'nearest' });
      }
      if (selectionSummary) {
        selectionSummary.textContent = 'Uploading 1 of ' + items.length;
      }
      if (submitButton) submitButton.disabled = true;
      fileInput.disabled = true;

      var singleFile = items.length === 1;

      try {
        for (var index = 0; index < items.length; index += 1) {
          var item = items[index];
          if (selectionSummary) {
            selectionSummary.textContent = 'Uploading ' + (index + 1) + ' of ' + items.length;
          }
          setSubmitBusy(true, 'Uploading ' + (index + 1) + ' of ' + items.length + '…');

          var result = null;

          for (var attempt = 1; attempt <= 3; attempt += 1) {
            item.attempt = attempt;
            item.retrying = attempt > 1;

            if (attempt > 1) {
              item.progress = 0;
              item.processing = false;
              applyItemState(item);
              if (selectionSummary) {
                selectionSummary.textContent =
                  'Uploading ' +
                  (index + 1) +
                  ' of ' +
                  items.length +
                  ' (retry ' +
                  attempt +
                  ' of 3)';
              }
              await wait(attempt === 2 ? 1000 : 2500);
            }

            result = await uploadAttempt(item, singleFile);
            item.processing = false;

            if (result.ok || !result.retryable || attempt === 3) break;
          }

          item.retrying = false;

          if (result.ok) {
            item.status = result.data.duplicate ? 'duplicate' : 'done';
            item.progress = 100;
            if (result.data.track && result.data.track.url) {
              item.trackUrl = result.data.track.url;
            }
          } else {
            item.status = 'error';
            item.error = result.error;
          }
          applyItemState(item);
        }
      } finally {
        uploading = false;
        setSubmitBusy(false);
        fileInput.disabled = false;
        selectionItems.forEach(applyItemState);
        syncSelectionState();
      }
    }

    fileInput.addEventListener('change', function () {
      if (syncingInput) return;
      addFiles(Array.prototype.slice.call(fileInput.files || []));
    });

    if (dropzone) {
      ['dragenter', 'dragover'].forEach(function (eventName) {
        dropzone.addEventListener(eventName, function (event) {
          event.preventDefault();
          dropzone.classList.add('is-dragging');
        });
      });
      ['dragleave', 'drop'].forEach(function (eventName) {
        dropzone.addEventListener(eventName, function (event) {
          event.preventDefault();
          dropzone.classList.remove('is-dragging');
        });
      });
      dropzone.addEventListener('drop', function (event) {
        var dropped = event.dataTransfer && event.dataTransfer.files;
        if (!dropped || !dropped.length) return;
        addFiles(dropped);
      });
    }

    if (selectionClear) {
      selectionClear.addEventListener('click', function () {
        if (uploading) return;
        selectionItems = [];
        if (selectionNote) selectionNote.hidden = true;
        renderSelection();
      });
    }

    uploadForm.addEventListener('submit', function (event) {
      var items = pendingItems();
      if (items.length === 0) return;
      event.preventDefault();
      if (submitButton && submitButton.disabled) return;
      runUploads(items.slice());
    });

    syncSelectionState();
  }

  /* ---------------------------------------------------------------- */
  /* Custom preview player                                             */
  /* ---------------------------------------------------------------- */

  var player = document.querySelector('[data-player]');
  if (player) {
    var audio = player.querySelector('[data-player-audio]');
    var toggle = player.querySelector('[data-player-toggle]');
    var playIcon = player.querySelector('[data-player-play]');
    var pauseIcon = player.querySelector('[data-player-pause]');
    var backButton = player.querySelector('[data-player-back]');
    var forwardButton = player.querySelector('[data-player-forward]');
    var seek = player.querySelector('[data-player-seek]');
    var volume = player.querySelector('[data-player-volume]');
    var currentLabel = player.querySelector('[data-player-current]');
    var durationLabel = player.querySelector('[data-player-duration]');
    var muteButton = player.querySelector('[data-player-mute]');
    var status = player.querySelector('[data-player-status]');
    var volumeIcon = player.querySelector('[data-player-volume-icon]');
    var mutedIcon = player.querySelector('[data-player-muted-icon]');
    var fallbackDuration = Number(audio.getAttribute('data-duration')) || 0;
    var duration = fallbackDuration;

    function formatPlaybackTime(seconds) {
      var total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
      var hours = Math.floor(total / 3600);
      var minutes = Math.floor((total % 3600) / 60);
      var secs = total % 60;
      var pad = function (value) {
        return value < 10 ? '0' + value : String(value);
      };
      return hours > 0
        ? hours + ':' + pad(minutes) + ':' + pad(secs)
        : minutes + ':' + pad(secs);
    }

    function setRangeFill(range, percent) {
      var clamped = Math.max(0, Math.min(100, percent));
      range.style.setProperty('--range-progress', clamped + '%');
    }

    function audioDuration() {
      return Number.isFinite(audio.duration) && audio.duration > 0
        ? audio.duration
        : duration;
    }

    function updateTimeline() {
      var total = audioDuration();
      var current = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
      var percent = total > 0 ? (current / total) * 100 : 0;
      seek.value = String(Math.round(percent * 10));
      setRangeFill(seek, percent);
      currentLabel.textContent = formatPlaybackTime(current);
      if (total > 0) {
        duration = total;
        durationLabel.textContent = formatPlaybackTime(total);
      }
    }

    function syncPlayState() {
      var playing = !audio.paused;
      playIcon.hidden = playing;
      pauseIcon.hidden = !playing;
      toggle.setAttribute('aria-pressed', String(playing));
      var label = playing ? 'Pause preview' : 'Play preview';
      toggle.setAttribute('aria-label', label);
      toggle.setAttribute('title', label);
    }

    function syncMuteState() {
      var muted = audio.muted || audio.volume === 0;
      volumeIcon.hidden = muted;
      mutedIcon.hidden = !muted;
      muteButton.setAttribute('aria-pressed', String(muted));
      var label = muted ? 'Unmute preview' : 'Mute preview';
      muteButton.setAttribute('aria-label', label);
      muteButton.setAttribute('title', label);
      setRangeFill(volume, muted ? 0 : audio.volume * 100);
    }

    function showPlayerError(message) {
      status.hidden = false;
      status.textContent = message;
      toggle.disabled = true;
      seek.disabled = true;
    }

    function seekBy(seconds) {
      var total = audioDuration();
      var target = Math.max(0, Math.min(total || Infinity, audio.currentTime + seconds));
      try {
        audio.currentTime = target;
      } catch (error) {
        // The stream may not be seekable until metadata has loaded.
      }
      updateTimeline();
    }

    audio.volume = 0.8;
    durationLabel.textContent = formatPlaybackTime(fallbackDuration);
    setRangeFill(seek, 0);
    syncMuteState();
    syncPlayState();

    audio.addEventListener('loadedmetadata', function () {
      var total = audioDuration();
      if (total > 0) duration = total;
      seek.disabled = false;
      updateTimeline();
    });

    audio.addEventListener('durationchange', updateTimeline);
    audio.addEventListener('timeupdate', updateTimeline);
    audio.addEventListener('play', syncPlayState);
    audio.addEventListener('pause', syncPlayState);
    audio.addEventListener('ended', function () {
      syncPlayState();
      updateTimeline();
    });
    audio.addEventListener('volumechange', syncMuteState);
    audio.addEventListener('error', function () {
      showPlayerError('Preview unavailable. Download the file instead.');
    });

    toggle.addEventListener('click', function () {
      if (audio.paused) {
        if (audio.ended) {
          try {
            audio.currentTime = 0;
          } catch (error) {
            // Ignore if the media is not seekable yet.
          }
        }
        var playback = audio.play();
        if (playback && typeof playback.catch === 'function') {
          playback.catch(function () {
            showPlayerError('Playback could not start. Try the download instead.');
          });
        }
      } else {
        audio.pause();
      }
    });

    backButton.addEventListener('click', function () {
      seekBy(-10);
    });

    forwardButton.addEventListener('click', function () {
      seekBy(10);
    });

    seek.addEventListener('input', function () {
      var total = audioDuration();
      var percent = Number(seek.value) / 10;
      setRangeFill(seek, percent);
      if (total > 0) {
        var target = (percent / 100) * total;
        currentLabel.textContent = formatPlaybackTime(target);
        try {
          audio.currentTime = target;
        } catch (error) {
          // Ignore a seek before the media is ready.
        }
      }
    });

    seek.addEventListener('change', updateTimeline);

    volume.addEventListener('input', function () {
      audio.muted = false;
      audio.volume = Number(volume.value) / 100;
    });

    muteButton.addEventListener('click', function () {
      if (audio.muted) {
        audio.muted = false;
        if (audio.volume === 0) {
          audio.volume = 0.8;
          volume.value = '80';
        }
      } else {
        audio.muted = true;
      }
    });
  }
})();
