// Rich Card 3D preview — vendored three.js r147 (UMD) + STL/OBJ/GLTF loaders.
// [2026-12-24] Multimodal audit gap 4: .stl/.obj/.gltf/.glb rich cards ended at a
// dead "Click Open to view in your 3D app" placeholder. They now mount a real
// inline viewer (drag = rotate, wheel = zoom).
// .blend stays a placeholder — Blender's own format needs the full app.
// CSP is script-src 'self': the libraries are VENDORED under vendor/three/ and
// never fetched from a CDN, so the viewer also works offline.
(function () {
  "use strict";

  const EXT3D = new Set(["stl", "obj", "gltf", "glb"]);
  const MAX_BYTES = 48 * 1024 * 1024; // bigger models are not previewable in a chat bubble
  const TRAIL_CAP = 6;
  const _seen = Object.create(null);
  let _emitted = 0;

  // Bounded, identity-only diagnostic (never echoes the user's path).
  function _trail(site, err) {
    const code = (err && (err.code || err.name || err.message)) || "unknown";
    const key = site + ":" + String(code).slice(0, 40);
    if (_seen[key]) return;
    _seen[key] = true;
    if (_emitted >= TRAIL_CAP) return;
    _emitted++;
    console.warn("[RC3D] " + site + " code=" + String(code).slice(0, 60));
  }

  function _extOf(p) {
    const m = /\.([A-Za-z0-9]+)\s*$/.exec(String(p || ""));
    return m ? m[1].toLowerCase() : "";
  }

  function _b64ToBuffer(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  }

  function _fail(body, msg) {
    body.innerHTML =
      '<div style="text-align:center;padding:20px;font-size:13px;color:#556;background:#f6f8ff;border-radius:8px;">\u{1F9CA} ' +
      msg +
      "</div>";
  }

  // Parse the bytes into a THREE.Object3D for the three formats three.js can read.
  function _objectFor(ext, buf) {
    if (ext === "stl") {
      const geo = new THREE.STLLoader().parse(buf);
      if (!geo || !geo.attributes || !geo.attributes.position) throw new Error("stl_empty");
      geo.computeVertexNormals();
      const mat = new THREE.MeshPhongMaterial({
        color: 0x8fb7ff,
        specular: 0x333333,
        shininess: 35,
        flatShading: true,
      });
      return Promise.resolve(new THREE.Mesh(geo, mat));
    }
    if (ext === "obj") {
      const text = new TextDecoder("utf-8").decode(buf);
      const obj = new THREE.OBJLoader().parse(text);
      obj.traverse(function (o) {
        if (o.isMesh && o.geometry) {
          if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals();
          o.material = new THREE.MeshPhongMaterial({ color: 0x8fb7ff, flatShading: true });
        }
      });
      return Promise.resolve(obj);
    }
    // gltf (json) / glb (binary)
    return new Promise(function (resolve, reject) {
      new THREE.GLTFLoader().parse(
        buf,
        "",
        function (gltf) {
          const root = gltf.scene || (gltf.scenes && gltf.scenes[0]);
          if (!root) reject(new Error("gltf_empty"));
          else resolve(root);
        },
        function (e) {
          reject(e || new Error("gltf_parse"));
        },
      );
    });
  }

  function _render(body, obj) {
    body.textContent = "";
    const w = Math.max(260, Math.min(body.clientWidth || 420, 460));
    const h = 300;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    renderer.setClearColor(0x0f172a, 1);

    const canvas = renderer.domElement;
    canvas.style.width = "100%";
    canvas.style.height = h + "px";
    canvas.style.borderRadius = "8px";
    canvas.style.cursor = "grab";
    canvas.style.display = "block";

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, w / h, 0.01, 1000);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x223355, 1.15));
    const dir = new THREE.DirectionalLight(0xffffff, 0.9);
    dir.position.set(1, 1.4, 1);
    scene.add(dir);

    // Centre at the origin and frame from the bounding sphere — any model size.
    const box = new THREE.Box3().setFromObject(obj);
    if (box.isEmpty()) throw new Error("empty_bbox");
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    obj.position.sub(center);
    const radius = Math.max(size.length() / 2, 1e-6);
    camera.position.set(radius * 1.9, radius * 1.4, radius * 2.2);
    camera.near = radius / 100;
    camera.far = radius * 200;
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    scene.add(obj);

    // Draw on demand — no idle rAF loop burning CPU in a chat bubble.
    let queued = false;
    function draw() {
      if (queued) return;
      queued = true;
      requestAnimationFrame(function () {
        queued = false;
        renderer.render(scene, camera);
      });
    }

    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    canvas.addEventListener("pointerdown", function (e) {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      canvas.style.cursor = "grabbing";
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch (e2) {
        _trail("capture", e2);
      }
    });
    canvas.addEventListener("pointermove", function (e) {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      obj.rotation.y += dx * 0.01;
      obj.rotation.x += dy * 0.01;
      draw();
    });
    function endDrag(e) {
      if (!dragging) return;
      dragging = false;
      canvas.style.cursor = "grab";
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch (e2) {
        _trail("release", e2);
      }
    }
    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);
    canvas.addEventListener(
      "wheel",
      function (e) {
        e.preventDefault();
        const f = e.deltaY > 0 ? 1.1 : 0.9;
        const d = camera.position.length() * f;
        if (d < radius * 0.4 || d > radius * 12) return;
        camera.position.multiplyScalar(f);
        camera.updateProjectionMatrix();
        draw();
      },
      { passive: false },
    );

    body.appendChild(canvas);
    const hint = document.createElement("div");
    hint.style.cssText = "font-size:11px;color:#889;text-align:center;margin-top:4px;";
    hint.textContent = "Drag to rotate · scroll to zoom";
    body.appendChild(hint);
    draw();
  }

  async function _upgrade(card) {
    if (!card || card.dataset.rc3d === "1") return;
    const path = card.dataset.filePath || "";
    const ext = _extOf(path);
    if (!EXT3D.has(ext)) return;
    const body = card.querySelector(".rich-card-body");
    if (!body) return;
    card.dataset.rc3d = "1";

    if (typeof THREE === "undefined" || !THREE.WebGLRenderer) {
      _trail("no_three", null);
      _fail(body, "3D viewer unavailable \u2014 click Open.");
      return;
    }
    const reader = window.YOY && window.YOY.readFileBase64;
    if (typeof reader !== "function") {
      _trail("no_ipc", null);
      _fail(body, "3D preview needs a binary read \u2014 click Open.");
      return;
    }

    body.innerHTML =
      '<div style="text-align:center;padding:18px;font-size:13px;color:#556;">\u{1F9CA} Loading 3D preview\u2026</div>';

    // [2026-12-24] Bob writes a path-traced cover PNG next to the model (same
    // stem). Show it as a poster immediately: the card has a real picture
    // before the mesh finishes decoding, and it stays as the fallback when the
    // viewer cannot start (no WebGL / decode failure). Absent cover = no-op.
    const coverPath = path.replace(/\.[^.]+$/, ".png");
    if (coverPath && coverPath !== path) {
      try {
        const coverRes = await reader(coverPath);
        if (coverRes && coverRes.success && coverRes.base64) {
          body.innerHTML =
            '<img alt="" style="max-width:100%;display:block;border-radius:8px;" src="data:image/png;base64,' +
            coverRes.base64 +
            '">';
        }
      } catch (e) {
        _trail("cover", e);
      }
    }

    let res;
    try {
      res = await reader(path);
    } catch (e) {
      _trail("read_ipc", e);
      _fail(body, "3D preview could not read the file \u2014 click Open.");
      return;
    }
    if (!res || !res.success || !res.base64) {
      _trail("read_fail", { code: (res && res.error) || "unknown" });
      _fail(body, "3D preview could not read the file \u2014 click Open.");
      return;
    }
    if (res.bytes > MAX_BYTES) {
      _fail(body, "Model too large to preview \u2014 click Open.");
      return;
    }

    let obj;
    try {
      obj = await _objectFor(ext, _b64ToBuffer(res.base64));
    } catch (e) {
      _trail("parse_" + ext, e);
      _fail(body, "This 3D file could not be decoded \u2014 click Open.");
      return;
    }
    try {
      _render(body, obj);
    } catch (e) {
      _trail("render", e);
      _fail(body, "3D preview failed to draw \u2014 click Open.");
    }
  }

  window.__rc3dUpgrade = function (card) {
    try {
      // fire-and-forget: the card is already on screen, the viewer swaps in when ready
      _upgrade(card).catch(function (e) {
        _trail("upgrade", e);
      });
    } catch (e) {
      _trail("upgrade_sync", e);
    }
  };
})();
