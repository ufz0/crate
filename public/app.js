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
  /* Multi-select and batched download                                 */
  /* ---------------------------------------------------------------- */

  var trackRows = Array.prototype.slice.call(document.querySelectorAll('[data-track-row]'));
  if (trackRows.length) {
    var bulkBar = document.querySelector('[data-bulk-bar]');
    var bulkCount = document.querySelector('[data-bulk-count]');
    var bulkDownload = document.querySelector('[data-bulk-download]');
    var bulkClear = document.querySelector('[data-bulk-clear]');
    var selectedTracks = new Set();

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
        bulkDownload.href = '/tracks/bulk-download?ids=' + encodeURIComponent(ids.join(','));
        bulkDownload.textContent =
          ids.length === 1 ? 'Download 1 file' : 'Download ' + ids.length + ' files';
      }
    }

    function setTrackSelected(id, selected) {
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
  var uploadQueue = document.querySelector('[data-upload-queue]');

  if (uploadForm && fileInput && uploadQueue) {
    var dropzone = uploadForm.querySelector('[data-dropzone]');
    var fileLabel = dropzone ? dropzone.querySelector('[data-file-name]') : null;
    var tagFields = uploadForm.querySelector('[data-tag-fields]');
    var multiHint = uploadForm.querySelector('[data-multi-hint]');
    var queueRows = uploadQueue.querySelector('[data-upload-rows]');
    var queueSummary = uploadQueue.querySelector('[data-upload-summary]');
    var queueClose = uploadQueue.querySelector('[data-upload-close]');
    var submitButton = uploadForm.querySelector('[data-upload-submit]');
    var csrfInput = uploadForm.querySelector('input[name="_csrf"]');
    var selectionPanel = uploadForm.querySelector('[data-upload-selection]');
    var selectionList = uploadForm.querySelector('[data-upload-selection-list]');
    var selectionSummary = uploadForm.querySelector('[data-upload-selection-summary]');
    var selectionNote = uploadForm.querySelector('[data-upload-selection-note]');
    var selectionClear = uploadForm.querySelector('[data-upload-clear]');
    var pendingFiles = [];
    var syncingInput = false;
    var maxFiles = Math.max(
      1,
      Number.parseInt(uploadForm.getAttribute('data-max-files'), 10) || 1,
    );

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

    function fileKey(file) {
      return file.name + '\u0000' + file.size + '\u0000' + file.lastModified;
    }

    function setInputFiles(files) {
      // Keep the real file input in sync so native form validation and no-JS
      // fallbacks still see the complete selection.
      if (typeof DataTransfer === 'function') {
        try {
          var transfer = new DataTransfer();
          files.forEach(function (file) {
            transfer.items.add(file);
          });
          syncingInput = true;
          fileInput.files = transfer.files;
        } catch (error) {
          // pendingFiles remains the source of truth for AJAX uploads.
        } finally {
          syncingInput = false;
        }
      }
      fileInput.required = files.length === 0;
    }

    function updateTagFields() {
      var multiple = pendingFiles.length > 1;
      if (tagFields) tagFields.disabled = multiple;
      if (multiHint) multiHint.hidden = !multiple;
    }

    function refreshSelection() {
      var files = pendingFiles;
      var total = files.reduce(function (sum, file) {
        return sum + file.size;
      }, 0);

      if (fileLabel) {
        if (files.length === 0) {
          fileLabel.textContent = 'No files chosen';
        } else if (files.length === 1) {
          fileLabel.textContent = files[0].name + ', ' + formatSize(files[0].size);
        } else {
          fileLabel.textContent = files.length + ' files selected, ' + formatSize(total);
        }
      }
      if (dropzone) dropzone.classList.toggle('has-file', files.length > 0);
      updateTagFields();

      if (selectionPanel) selectionPanel.hidden = files.length === 0;
      if (selectionSummary) {
        selectionSummary.textContent =
          files.length === 0
            ? ''
            : files.length + ' of ' + maxFiles + ' files, ' + formatSize(total);
      }

      if (selectionList) {
        selectionList.textContent = '';
        var fragment = document.createDocumentFragment();
        files.forEach(function (file) {
          var key = fileKey(file);
          var item = document.createElement('li');
          item.className = 'upload-selection-item';

          var details = document.createElement('div');
          details.className = 'upload-selection-file';
          var name = document.createElement('span');
          name.className = 'upload-selection-name';
          name.textContent = file.name;
          var size = document.createElement('span');
          size.className = 'upload-selection-size';
          size.textContent = formatSize(file.size);
          details.appendChild(name);
          details.appendChild(size);

          var remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'upload-selection-remove';
          remove.textContent = 'Remove';
          remove.setAttribute('aria-label', 'Remove ' + file.name + ' from the upload selection');
          remove.addEventListener('click', function () {
            pendingFiles = pendingFiles.filter(function (candidate) {
              return fileKey(candidate) !== key;
            });
            if (selectionNote) selectionNote.hidden = true;
            refreshSelection();
          });

          item.appendChild(details);
          item.appendChild(remove);
          fragment.appendChild(item);
        });
        selectionList.appendChild(fragment);
      }

      setInputFiles(files);
    }

    function addFiles(files) {
      if (!files || !files.length || fileInput.disabled) return;
      var skipped = 0;
      Array.prototype.slice.call(files).forEach(function (file) {
        if (pendingFiles.length >= maxFiles) {
          skipped += 1;
          return;
        }
        var key = fileKey(file);
        var exists = pendingFiles.some(function (candidate) {
          return fileKey(candidate) === key;
        });
        if (!exists) pendingFiles.push(file);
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
      refreshSelection();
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
        if (!dropped || !dropped.length || fileInput.disabled) return;
        addFiles(dropped);
      });
    }

    if (selectionClear) {
      selectionClear.addEventListener('click', function () {
        pendingFiles = [];
        if (selectionNote) selectionNote.hidden = true;
        refreshSelection();
      });
    }

    refreshSelection();

    function createQueueRow(file) {
      var item = document.createElement('li');
      item.className = 'upload-queue-item';

      var head = document.createElement('div');
      head.className = 'upload-item-head';
      var name = document.createElement('span');
      name.className = 'upload-item-name';
      name.textContent = file.name;
      var status = document.createElement('span');
      status.className = 'upload-item-status';
      status.textContent = 'Waiting';
      head.appendChild(name);
      head.appendChild(status);

      var progress = document.createElement('progress');
      progress.className = 'upload-progress';
      progress.max = 100;
      progress.value = 0;
      progress.setAttribute('aria-label', 'Upload progress for ' + file.name);

      var foot = document.createElement('div');
      foot.className = 'upload-item-foot';
      var meta = document.createElement('span');
      meta.className = 'upload-item-meta';
      meta.textContent = formatSize(file.size);
      var link = document.createElement('a');
      link.className = 'upload-item-link';
      link.textContent = 'Open track';
      link.hidden = true;
      foot.appendChild(meta);
      foot.appendChild(link);

      var errorText = document.createElement('p');
      errorText.className = 'upload-item-error';
      errorText.hidden = true;

      item.appendChild(head);
      item.appendChild(progress);
      item.appendChild(foot);
      item.appendChild(errorText);

      return {
        file: file,
        element: item,
        status: status,
        progress: progress,
        link: link,
        error: errorText,
      };
    }

    function gatherFields(singleFile) {
      var data = new FormData();
      data.append('_csrf', csrfInput ? csrfInput.value : '');
      var uploader = uploadForm.querySelector('input[name="uploader_name"]');
      if (uploader && uploader.value.trim()) {
        data.append('uploader_name', uploader.value.trim());
      }
      if (singleFile) {
        ['title', 'artist', 'album', 'genre'].forEach(function (name) {
          var field = uploadForm.querySelector('[name="' + name + '"]');
          if (field && field.value.trim()) data.append(name, field.value);
        });
      }
      return data;
    }

    function uploadOne(item, singleFile) {
      return new Promise(function (resolve) {
        var xhr = new XMLHttpRequest();
        var data = gatherFields(singleFile);
        data.append('audio', item.file, item.file.name);
        xhr.open('POST', '/upload', true);
        xhr.setRequestHeader('Accept', 'application/json');
        xhr.upload.addEventListener('progress', function (event) {
          if (!event.lengthComputable) return;
          var percent = Math.max(
            0,
            Math.min(99, Math.round((event.loaded / event.total) * 100)),
          );
          item.progress.value = percent;
          item.status.textContent = 'Uploading ' + percent + '%';
        });
        xhr.upload.addEventListener('load', function () {
          item.progress.value = 99;
          item.status.textContent = 'Processing';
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
          } else {
            resolve({
              ok: false,
              error:
                payload && payload.error
                  ? payload.error
                  : 'Upload failed with status ' + xhr.status + '.',
            });
          }
        });
        xhr.addEventListener('error', function () {
          resolve({ ok: false, error: 'Network error while uploading.' });
        });
        xhr.addEventListener('abort', function () {
          resolve({ ok: false, error: 'Upload cancelled.' });
        });
        xhr.send(data);
      });
    }

    async function runUploads(files) {
      queueRows.textContent = '';
      uploadQueue.hidden = false;
      if (typeof uploadQueue.scrollIntoView === 'function') {
        uploadQueue.scrollIntoView({ block: 'nearest' });
      }
      if (queueClose) queueClose.hidden = true;

      // The progress panel takes over from the pre-upload selection list.
      pendingFiles = [];
      if (selectionNote) selectionNote.hidden = true;
      refreshSelection();

      if (submitButton) submitButton.disabled = true;
      fileInput.disabled = true;

      var items = files.map(function (file) {
        var item = createQueueRow(file);
        queueRows.appendChild(item.element);
        return item;
      });

      var saved = 0;
      var duplicates = 0;
      var failed = 0;
      var singleFile = files.length === 1;

      for (var index = 0; index < items.length; index += 1) {
        var item = items[index];
        item.element.classList.add('is-uploading');
        item.status.textContent = 'Preparing';
        if (queueSummary) {
          queueSummary.textContent = 'Uploading ' + (index + 1) + ' of ' + items.length;
        }

        var result = await uploadOne(item, singleFile);
        item.element.classList.remove('is-uploading');

        if (result.ok) {
          item.element.classList.add('is-done');
          item.progress.value = 100;
          item.status.textContent = result.data.duplicate ? 'Already in crate' : 'Added';
          if (result.data.track && result.data.track.url) {
            item.link.href = result.data.track.url;
            item.link.hidden = false;
          }
          if (result.data.duplicate) duplicates += 1;
          else saved += 1;
        } else {
          item.element.classList.add('is-error');
          item.status.textContent = 'Failed';
          item.error.textContent = result.error;
          item.error.hidden = false;
          failed += 1;
        }
      }

      if (submitButton) submitButton.disabled = false;
      fileInput.disabled = false;
      pendingFiles = [];
      refreshSelection();

      if (queueClose) queueClose.hidden = false;
      if (queueSummary) {
        var parts = [];
        if (saved) parts.push(saved + (saved === 1 ? ' file added' : ' files added'));
        if (duplicates) {
          parts.push(
            duplicates + (duplicates === 1 ? ' file was already in the crate' : ' files were already in the crate'),
          );
        }
        if (failed) parts.push(failed + (failed === 1 ? ' file failed' : ' files failed'));
        queueSummary.textContent = parts.length ? parts.join('. ') + '.' : 'No files uploaded.';
      }
    }

    uploadForm.addEventListener('submit', function (event) {
      var files = pendingFiles.slice();
      if (files.length === 0) return;
      event.preventDefault();
      if (submitButton && submitButton.disabled) return;
      runUploads(files);
    });

    if (queueClose) {
      queueClose.addEventListener('click', function () {
        uploadQueue.hidden = true;
        queueRows.textContent = '';
      });
    }
  }
})();
