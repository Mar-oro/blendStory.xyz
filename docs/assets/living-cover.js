const frame = document.querySelector('#cover-frame');
const button = document.querySelector('#cover-motion');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let visible = false;
let paused = false;
let loading = false;
let scene;

const observer = new IntersectionObserver(([entry]) => {
  visible = entry.isIntersecting;
  update();
});
observer.observe(frame);

button.addEventListener('click', () => {
  paused = !paused;
  button.textContent = paused ? 'Resume cover motion' : 'Pause cover motion';
  update();
});
document.addEventListener('visibilitychange', update);
reducedMotion.addEventListener('change', update);

async function update() {
  const playing = visible && !paused && !document.hidden && !reducedMotion.matches;
  if (scene) {
    scene.setPlaying(playing);
    return;
  }
  if (!playing || loading) return;

  loading = true;
  try {
    scene = await createCover();
    button.hidden = false;
    update();
  } catch {
    // The original illustration stays available if WebGL or the module fails.
    observer.disconnect();
  }
}

async function createCover() {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('webgl2', { alpha: true, antialias: false });
  if (!context) throw new Error('WebGL2 unavailable');

  const img = frame.querySelector('img');
  const [THREE] = await Promise.all([
    import('./vendor/three-r187/three.module.js'),
    img.decode(),
  ]);
  const renderer = new THREE.WebGLRenderer({ canvas, context, alpha: true });
  const scene = new THREE.Scene();
  const distance = 3;
  const height = 1.5;
  const width = height * 16 / 9;
  const camera = new THREE.PerspectiveCamera(2 * Math.atan(height / (2 * distance)) * 180 / Math.PI);
  camera.position.z = distance;

  // Trace the foreground and monitor in photo coordinates. The projection
  // correction preserves the original composition from the resting camera.
  const geometry = new THREE.PlaneGeometry(width, height, 96, 54);
  const { position, uv } = geometry.attributes;
  const smooth = THREE.MathUtils.smoothstep;
  for (let i = 0; i < position.count; i++) {
    const x = uv.getX(i);
    const y = 1 - uv.getY(i);
    const notes = smooth(y, .52, .92);
    const books = smooth(x, .05, .15) * (1 - smooth(x, .39, .48))
      * smooth(y, .12, .25) * (1 - smooth(y, .55, .68));
    const monitor = smooth(x, .46, .55) * (1 - smooth(x, .83, .89))
      * (1 - smooth(y, .43, .55));
    const depth = .32 * notes + .14 * books + .08 * monitor;
    const projection = (distance - depth) / distance;
    position.setXYZ(i, position.getX(i) * projection, position.getY(i) * projection, depth);
  }

  const photo = new THREE.Texture(img);
  photo.colorSpace = THREE.SRGBColorSpace;
  photo.needsUpdate = true;
  const uniforms = {
    artwork: { value: photo },
    elapsed: { value: 0 },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: `
      varying vec2 photoUV;
      void main() {
        photoUV = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D artwork;
      uniform float elapsed;
      varying vec2 photoUV;
      void main() {
        vec3 color = texture2D(artwork, photoUV).rgb;
        vec2 p = vec2(photoUV.x, 1.0 - photoUV.y);
        // Follow the edges and perspective of the laptop screen in the source.
        float screenMask = smoothstep(0.0, 0.008, p.x - (0.506 - 0.073 * p.y))
          * smoothstep(0.0, 0.008, (0.878 - 0.052 * p.y) - p.x)
          * smoothstep(0.0, 0.009, p.y - (0.04 + 0.091 * (p.x - 0.51)))
          * smoothstep(0.0, 0.009, (0.42 + 0.138 * (p.x - 0.48)) - p.y);
        float screenY = p.y - 0.10 * (p.x - 0.5);
        float sweep = 0.04 + 0.46 * fract(elapsed / 5.6);
        float line = exp(-abs(screenY - sweep) * 64.0);
        color += screenMask * line * vec3(0.012, 0.105, 0.065);
        gl_FragColor = vec4(color, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
  const mesh = new THREE.Mesh(geometry, material);
  scene.add(mesh);

  let pointerX = 0;
  let pointerY = 0;
  let last = 0;
  let animationTime = 0;
  let lost = false;
  const resize = () => {
    const { clientWidth: w, clientHeight: h } = frame;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  const sizeObserver = new ResizeObserver(resize);
  sizeObserver.observe(frame);
  resize();

  frame.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'mouse') return;
    const bounds = frame.getBoundingClientRect();
    pointerX = (event.clientX - bounds.left) / bounds.width - .5;
    pointerY = (event.clientY - bounds.top) / bounds.height - .5;
  });
  frame.addEventListener('pointerleave', () => {
    pointerX = 0;
    pointerY = 0;
  });
  const started = frame.closest('.living-cover').offsetTop;
  const render = (now) => {
    const dt = last ? Math.min(now - last, 50) : 16;
    last = now;
    animationTime += dt / 1000;
    const scroll = THREE.MathUtils.clamp((scrollY - started) / frame.clientHeight, 0, 1);
    camera.position.x = THREE.MathUtils.damp(camera.position.x, pointerX * .12 + scroll * .075, 5, dt / 1000);
    camera.position.y = THREE.MathUtils.damp(camera.position.y, -pointerY * .09 - scroll * .047, 5, dt / 1000);
    camera.position.z = distance - .11 - scroll * .14;
    uniforms.elapsed.value = animationTime;
    renderer.render(scene, camera);
  };

  canvas.setAttribute('aria-hidden', 'true');
  canvas.addEventListener('webglcontextlost', () => {
    lost = true;
    renderer.setAnimationLoop(null);
    sizeObserver.disconnect();
    canvas.remove();
    button.hidden = true;
  });
  render(performance.now());
  frame.append(canvas);

  return {
    setPlaying(playing) {
      if (lost) {
        button.hidden = true;
        return;
      }
      if (playing) last = 0;
      renderer.setAnimationLoop(playing ? render : null);
    },
  };
}
