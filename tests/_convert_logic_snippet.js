      // ════════════════════════════════════════════════
      // ═══ 格式转换：手机本地转换（2026-10-23 重做）═══
      //   旧实现：FormData 上传后端 → 轮询任务 → 下载（需 Admin Token / 网络 / 服务端）
      //   新实现：Web Worker + 内嵌 @playcanvas/splat-transform（含 WebP WASM）
      //          → 全程设备本地，产物存进「本地模型目录」，离线可用。
      //   能力对齐后端：PLY/SPZ/SPLAT/SOG → SPZ / SOG(单文件) / PLY
      //   LOD 分片流式需服务端 octree，本页不做（面板已注明）。
      // ════════════════════════════════════════════════
      function initConvertLogic() {
        var fileEl = subBody.querySelector('#convFile');
        var prog = subBody.querySelector('#convProgress'), fill = subBody.querySelector('#convBarFill');
        var st = subBody.querySelector('#convStatus'), list = subBody.querySelector('#convList');
        var pickCard = subBody.querySelector('#convPickCard');
        var pickedRow = subBody.querySelector('#convPickedRow');
        var pickedName = subBody.querySelector('#convPickedName');
        var goBtn = subBody.querySelector('#convGo');
        var goDesc = subBody.querySelector('#convGoDesc');
        var segEl = subBody.querySelector('#convTargetSeg');
        var descEl = subBody.querySelector('#convTargetDesc');

        var picked = null;          // File
        var target = 'spz';
        var busy = false;

        var DESCS = {
          spz: 'SPZ：Niantic 压缩格式，体积小、解析快，手机加载最省内存。',
          sog: 'SOG：单文件压缩纹理（WebP + meta.json 打包），压缩率最高，适合长期保存。',
          ply: 'PLY：标准未压缩格式，通用性最好但体积大（一般用于导出到电脑端处理）。'
        };

        if (!window.LocalConvert) {
          subBody.innerHTML = '<div class="panel-hint">转换引擎未加载（convert-local.js 缺失），请重新安装应用。</div>';
          return;
        }

        segEl.querySelectorAll('button').forEach(function (b) {
          b.addEventListener('click', function () {
            if (busy) return;
            target = b.getAttribute('data-tf') || 'spz';
            segEl.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); });
            if (descEl) descEl.textContent = DESCS[target] || '';
          });
        });

        function refreshGo() {
          if (!goBtn) return;
          var ready = !!picked && !busy;
          goBtn.disabled = !ready;
          goBtn.style.opacity = ready ? '1' : '.5';
          if (goDesc) {
            goDesc.textContent = busy ? '转换中…'
              : picked ? ('输出：' + picked.name.replace(/\.[^.]+$/, '') + '.' + target + ' · 约 ' + (picked.size / 1048576).toFixed(1) + ' MB 源文件')
              : '先选择模型文件';
          }
        }

        fileEl.addEventListener('change', function (e) {
          var f = e.target.files && e.target.files[0];
          if (!f || busy) return;
          picked = f;
          if (pickedRow) pickedRow.style.display = 'flex';
          if (pickedName) pickedName.textContent = f.name + ' · ' + (f.size / 1048576).toFixed(1) + ' MB';
          if (pickCard) pickCard.style.display = 'none';
          list.innerHTML = '';
          refreshGo();
        });

        subBody.querySelector('#convReplaceBtn').addEventListener('click', function () {
          if (busy) return;
          picked = null; fileEl.value = '';
          if (pickedRow) pickedRow.style.display = 'none';
          if (pickCard) pickCard.style.display = 'block';
          refreshGo();
        });

        // 编码阶段没有细粒度进度回调（库内部一次性写完），用阶段 + 缓慢爬升表达真实感
        var creepTimer = null;
        function startCreep(from, to) {
          stopCreep();
          var cur = from;
          creepTimer = setInterval(function () {
            if (cur < to) { cur = Math.min(to, cur + Math.max(0.4, (to - cur) * 0.06)); fill.style.width = cur.toFixed(1) + '%'; }
          }, 400);
        }
        function stopCreep() { if (creepTimer) { clearInterval(creepTimer); creepTimer = null; } }

        goBtn.addEventListener('click', function () {
          if (busy || !picked) return;
          busy = true; refreshGo();
          list.innerHTML = '';
          prog.classList.remove('hidden');
          fill.style.width = '2%';
          st.textContent = '准备转换…';

          window.LocalConvert.convert(picked, target, function (phase, pct) {
            st.textContent = phase + '…';
            if (pct <= 25) { stopCreep(); fill.style.width = Math.max(2, pct) + '%'; }
            else if (pct < 100) startCreep(25, 92);
            else { stopCreep(); fill.style.width = '100%'; }
          }).then(function (r) {
            stopCreep(); fill.style.width = '100%';
            st.textContent = '✅ 转换完成（' + (r.bytes / 1048576).toFixed(1) + ' MB，耗时 ' + (r.ms / 1000).toFixed(1) + 's）';

            // 存进「本地模型目录」→ 首页网格立即可见、离线可用
            var id = 'conv:' + Date.now() + ':' + Math.random().toString(36).slice(2, 7);
            var rec = {
              id: id,
              name: r.name,
              format: r.fmt,
              ext: r.fmt,
              size: r.bytes,
              blob: r.blob,
              platform: 'local-convert'
            };
            return window.LocalModels.save(rec).then(function () {
              list.innerHTML =
                '<div class="next-step">已保存到<b>本地模型目录</b>：' + r.name +
                  '（' + (r.bytes / 1048576).toFixed(1) + ' MB）<br/>可以直接打开，或回首页网格查看。</div>' +
                '<div style="display:flex;gap:8px;margin-top:8px">' +
                  '<button id="convOpen" class="btn-primary sm" style="flex:1;cursor:pointer">打开模型</button>' +
                  '<a class="btn-primary sm" style="flex:1;text-align:center;text-decoration:none;line-height:2" ' +
                    'href="index.html?v=' + BUILD_VERSION + '">去首页</a></div>';
              var ob = list.querySelector('#convOpen');
              if (ob) ob.addEventListener('click', function () {
                window.LocalModels.objectUrl(id).then(function (o) {
                  var fmt = o.rec.format || o.rec.ext || r.fmt;
                  openLocalViewer(o.url, viewerFor(fmt), fmt, id);
                }).catch(function (e2) { showToast('打开失败：' + ((e2 && e2.message) || e2)); });
              });
              showToast('转换完成，已存入本地目录');
            });
          }).catch(function (err) {
            stopCreep(); fill.style.width = '0%';
            st.textContent = '❌ 转换失败：' + humanErr(err);
            showToast('转换失败：' + humanErr(err));
          }).then(function () {
            busy = false; refreshGo();
          });
        });

        refreshGo();
      }

