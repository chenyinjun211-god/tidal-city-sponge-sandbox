// 全部纹理由 Canvas 在代码内生成，不加载任何外部图片。
import * as THREE from 'three';

/** 建筑立面：浅底 + 规则窗格，配合 instanceColor 给每栋楼着色 */
export function makeFacadeTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const g = c.getContext('2d')!;
  // 墙体基底（近白，实例色相乘后得到柔和彩色立面）
  g.fillStyle = '#f4f1ea';
  g.fillRect(0, 0, c.width, c.height);

  const cols = 8;
  const rows = 18;
  const cw = c.width / cols;
  const rh = c.height / rows;
  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      const x = col * cw + cw * 0.2;
      const y = r * rh + rh * 0.22;
      const w = cw * 0.6;
      const h = rh * 0.56;
      // 少量“亮灯”窗，增加微缩城市生气（固定图案，可复现）
      const lit = (r * 13 + col * 7) % 11 === 0;
      g.fillStyle = lit ? '#ffe6a8' : '#5d7488';
      g.fillRect(x, y, w, h);
      g.fillStyle = 'rgba(255,255,255,0.18)';
      g.fillRect(x + 1, y + 1, w * 0.35, h * 0.4);
    }
  }
  // 楼层分缝
  g.strokeStyle = 'rgba(60,60,60,0.10)';
  g.lineWidth = 1;
  for (let r = 1; r < rows; r++) {
    g.beginPath();
    g.moveTo(0, r * rh);
    g.lineTo(c.width, r * rh);
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/** 雨丝粒子贴图：竖向渐变细线 */
export function makeRainTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 16;
  c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, 0, 64);
  grad.addColorStop(0, 'rgba(200,225,255,0)');
  grad.addColorStop(0.35, 'rgba(200,225,255,0.85)');
  grad.addColorStop(1, 'rgba(220,238,255,0.15)');
  g.strokeStyle = grad;
  g.lineWidth = 2.2;
  g.beginPath();
  g.moveTo(8, 2);
  g.lineTo(8, 62);
  g.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** 柔和圆形光斑（路灯/太阳） */
export function makeGlowTexture(inner = 'rgba(255,236,180,0.95)', outer = 'rgba(255,214,120,0)'): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 2, 32, 32, 32);
  grad.addColorStop(0, inner);
  grad.addColorStop(0.35, inner.replace('0.95', '0.45'));
  grad.addColorStop(1, outer);
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
