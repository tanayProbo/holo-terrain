// ─────────────────────────────────────────────────────────────────────────────
//  handReticle.js — Holographic 3D terrain sculpt reticle & airborne hand orb
//  Renders a ground target ring, pinch-fill gauge, vertical laser tether,
//  and dynamic mode color for POINT (raise), FIST (dig), PINCH (steer), OPEN (alt).
// ─────────────────────────────────────────────────────────────────────────────
import * as THREE from 'three';

const MODE_COLORS = {
  raise: new THREE.Color('#ff3ea5'),
  dig: new THREE.Color('#38f6ff'),
  steer: new THREE.Color('#ffe08a'),
  alt: new THREE.Color('#a875ff'),
};

function makeArcGeometry(innerR, outerR, thetaLength, segments = 48) {
  return new THREE.RingGeometry(innerR, outerR, segments, 1, 0, thetaLength);
}

export class HandReticle {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.group.visible = false;
    scene.add(this.group);

    this.ground = new THREE.Group();
    this.group.add(this.ground);

    // Outer rotating segmented radar ring
    this.outerMat = new THREE.MeshBasicMaterial({
      color: MODE_COLORS.raise,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.outerSegments = new THREE.Group();
    this.outerSegments.rotation.x = -Math.PI / 2;
    for (let i = 0; i < 4; i++) {
      const arc = new THREE.Mesh(makeArcGeometry(4.5, 4.9, Math.PI * 0.34, 24), this.outerMat);
      arc.rotation.z = i * (Math.PI / 2);
      this.outerSegments.add(arc);
    }
    this.ground.add(this.outerSegments);

    // Pulsing inner core halo
    this.coreMat = new THREE.MeshBasicMaterial({
      color: MODE_COLORS.raise,
      transparent: true,
      opacity: 0.38,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.coreDisc = new THREE.Mesh(new THREE.CircleGeometry(3.4, 32), this.coreMat);
    this.coreDisc.rotation.x = -Math.PI / 2;
    this.ground.add(this.coreDisc);

    // Expanding/contracting action pulse rings
    this.pulseRings = [];
    for (let i = 0; i < 2; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: MODE_COLORS.raise,
        transparent: true,
        opacity: 0.5,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(new THREE.RingGeometry(1.9, 2.25, 40), mat);
      mesh.rotation.x = -Math.PI / 2;
      this.ground.add(mesh);
      this.pulseRings.push({ mesh, mat, phase: i * 0.5 });
    }

    // Pinch-fill ring (dynamically updated arc via custom ShaderMaterial)
    this.pinchMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: {
        uFill: { value: 0 },
        uColor: { value: MODE_COLORS.steer.clone() },
        uOpacity: { value: 0.9 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform float uFill;
        uniform vec3 uColor;
        uniform float uOpacity;
        varying vec2 vUv;
        void main() {
          vec2 p = vUv * 2.0 - 1.0;
          float r = length(p);
          float ring = smoothstep(0.68, 0.72, r) * (1.0 - smoothstep(0.84, 0.88, r));
          float ang = (atan(p.y, p.x) + 3.14159265) / 6.2831853;
          float fill = smoothstep(0.0, 0.03, uFill - ang);
          float baseTrack = ring * 0.16;
          float active = ring * fill * 1.1;
          float a = (baseTrack + active) * uOpacity;
          if (a < 0.01) discard;
          gl_FragColor = vec4(uColor * (1.0 + active * 0.9), a);
        }
      `,
    });
    this.pinchRing = new THREE.Mesh(new THREE.PlaneGeometry(7.6, 7.6), this.pinchMat);
    this.pinchRing.rotation.x = -Math.PI / 2;
    this.pinchRing.position.y = 0.08;
    this.ground.add(this.pinchRing);

    // Vertical laser tether connecting ground target to airborne hand orb
    const beamGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 10, 0),
    ]);
    this.beamMat = new THREE.LineBasicMaterial({
      color: MODE_COLORS.raise,
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.beam = new THREE.Line(beamGeo, this.beamMat);
    this.group.add(this.beam);

    // Airborne holographic hand orb
    this.orb = new THREE.Group();
    this.orbCoreMat = new THREE.MeshBasicMaterial({
      color: '#ffffff',
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.orbShellMat = new THREE.MeshBasicMaterial({
      color: MODE_COLORS.raise,
      wireframe: true,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.orb.add(new THREE.Mesh(new THREE.SphereGeometry(0.18, 12, 12), this.orbCoreMat));
    this.orbShell = new THREE.Mesh(new THREE.IcosahedronGeometry(0.42, 1), this.orbShellMat);
    this.orb.add(this.orbShell);
    this.group.add(this.orb);

    this.color = MODE_COLORS.raise.clone();
    this.smoothGround = new THREE.Vector3();
    this.smoothOrb = new THREE.Vector3();
    this.hasInit = false;
  }

  update({ visible, groundPos, orbPos, mode, pinch, strength, radius, time, dt }) {
    if (!visible) {
      this.group.visible = false;
      this.hasInit = false;
      return;
    }
    this.group.visible = true;

    if (!this.hasInit) {
      this.smoothGround.copy(groundPos);
      this.smoothOrb.copy(orbPos);
      this.hasInit = true;
    } else {
      const k = 1 - Math.exp(-22 * dt);
      this.smoothGround.lerp(groundPos, k);
      this.smoothOrb.lerp(orbPos, k);
    }

    const targetCol = MODE_COLORS[mode] || MODE_COLORS.alt;
    this.color.lerp(targetCol, 1 - Math.exp(-16 * dt));

    this.ground.position.set(this.smoothGround.x, this.smoothGround.y + 0.55, this.smoothGround.z);
    const scale = Math.max(0.55, (radius || 10) / 10);
    this.ground.scale.setScalar(scale);

    // Rotate outer reticle dynamically by mode
    const dir = mode === 'dig' ? -1 : 1;
    this.outerSegments.rotation.z += dt * dir * (mode === 'alt' ? 0.6 : 1.9);

    this.outerMat.color.copy(this.color);
    this.coreMat.color.copy(this.color);
    this.coreMat.opacity = mode === 'alt' ? 0.14 : 0.28 + Math.sin(time * 8) * 0.08;
    this.pinchMat.uniforms.uColor.value.copy(this.color);
    this.pinchMat.uniforms.uFill.value = mode === 'raise' || mode === 'dig' ? Math.max(pinch, strength * 0.85) : pinch;
    this.pinchMat.uniforms.uOpacity.value = 0.85;

    // Expanding rings (raise) or imploding rings (dig)
    for (const pr of this.pulseRings) {
      pr.mat.color.copy(this.color);
      const t = (time * (mode === 'raise' || mode === 'dig' ? 1.15 : 0.4) + pr.phase) % 1;
      if (mode === 'dig') {
        const s = 2.2 - t * 1.95;
        pr.mesh.scale.setScalar(s);
        pr.mesh.position.y = (1 - t) * 1.8;
        pr.mat.opacity = Math.sin(t * Math.PI) * 0.65;
      } else if (mode === 'raise') {
        const s = 0.4 + t * 1.85;
        pr.mesh.scale.setScalar(s);
        pr.mesh.position.y = t * 3.2;
        pr.mat.opacity = (1 - t) * 0.72;
      } else {
        const s = 0.9 + t * 0.85;
        pr.mesh.scale.setScalar(s);
        pr.mesh.position.y = t * 0.6;
        pr.mat.opacity = (1 - t) * 0.3;
      }
    }

    // Airborne orb + vertical laser tether
    this.orb.position.copy(this.smoothOrb);
    this.orbShell.rotation.x += dt * 1.6;
    this.orbShell.rotation.y += dt * 2.1;
    this.orbShellMat.color.copy(this.color);
    const orbScale = 0.8 + pinch * 0.5 + (mode === 'raise' || mode === 'dig' ? 0.35 : 0);
    this.orb.scale.setScalar(orbScale);

    const posArr = this.beam.geometry.attributes.position.array;
    posArr[0] = this.smoothGround.x;
    posArr[1] = this.smoothGround.y + 0.55;
    posArr[2] = this.smoothGround.z;
    posArr[3] = this.smoothOrb.x;
    posArr[4] = this.smoothOrb.y;
    posArr[5] = this.smoothOrb.z;
    this.beam.geometry.attributes.position.needsUpdate = true;
    this.beamMat.color.copy(this.color);
    this.beamMat.opacity = mode === 'alt' ? 0.22 : 0.62;
  }

  dispose() {
    this.scene.remove(this.group);
  }
}

/** Minimal glowing 3D burst particles ejected when actively raising/digging terrain. */
export class SculptBursts {
  constructor(scene, count = 240) {
    this.count = count;
    this.cursor = 0;
    this.positions = new Float32Array(count * 3);
    this.velocities = new Float32Array(count * 3);
    this.colors = new Float32Array(count * 3);
    this.life = new Float32Array(count);
    this.maxLife = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      this.positions[i * 3 + 1] = -9999;
      this.life[i] = 0;
      this.maxLife[i] = 1;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.colors, 3));
    geo.setAttribute('aLife', new THREE.BufferAttribute(this.life, 1));

    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aColor;
        attribute float aLife;
        varying vec3 vColor;
        varying float vLife;
        void main() {
          vColor = aColor;
          vLife = aLife;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp((38.0 * aLife) / max(-mv.z, 1.0), 1.0, 14.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec3 vColor;
        varying float vLife;
        void main() {
          if (vLife <= 0.01) discard;
          float r = length(gl_PointCoord - 0.5);
          if (r > 0.5) discard;
          float glow = pow(1.0 - r * 2.0, 2.0);
          gl_FragColor = vec4(vColor * 1.8, glow * vLife);
        }
      `,
    });

    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
    scene.add(this.points);
  }

  emit(origin, mode, amount = 3) {
    const isDig = mode === 'dig';
    const r = isDig ? 0.22 : 1.0;
    const g = isDig ? 0.96 : 0.28 + Math.random() * 0.4;
    const b = isDig ? 1.0 : 0.65;

    for (let n = 0; n < amount; n++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % this.count;
      const i3 = i * 3;
      const ang = Math.random() * Math.PI * 2;
      const rad = 0.6 + Math.random() * 3.8;
      this.positions[i3] = origin.x + Math.cos(ang) * rad;
      this.positions[i3 + 1] = origin.y + (isDig ? 2.5 : 0.4);
      this.positions[i3 + 2] = origin.z + Math.sin(ang) * rad;

      const sp = 1.5 + Math.random() * 4.5;
      this.velocities[i3] = Math.cos(ang) * sp * (isDig ? -0.5 : 0.8);
      this.velocities[i3 + 1] = isDig ? -(4 + Math.random() * 7) : 7 + Math.random() * 11;
      this.velocities[i3 + 2] = Math.sin(ang) * sp * (isDig ? -0.5 : 0.8);

      this.colors[i3] = r;
      this.colors[i3 + 1] = g;
      this.colors[i3 + 2] = b;
      this.maxLife[i] = 0.55 + Math.random() * 0.65;
      this.life[i] = 1.0;
    }
  }

  update(dt) {
    for (let i = 0; i < this.count; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt / this.maxLife[i];
      if (this.life[i] <= 0) {
        this.life[i] = 0;
        this.positions[i * 3 + 1] = -9999;
        continue;
      }
      const i3 = i * 3;
      this.positions[i3] += this.velocities[i3] * dt;
      this.positions[i3 + 1] += this.velocities[i3 + 1] * dt;
      this.positions[i3 + 2] += this.velocities[i3 + 2] * dt;
      this.velocities[i3 + 1] -= 4.2 * dt;
    }
    this.points.geometry.attributes.position.needsUpdate = true;
    this.points.geometry.attributes.aColor.needsUpdate = true;
    this.points.geometry.attributes.aLife.needsUpdate = true;
  }
}
