# Calibrate the probe on the holder: deflection sensitivity from a force curve on a hard surface, then the spring
# constant from the thermal noise of the free lever. Until then the instrument uses the numbers on the box, and
# every force and modulus it reports is off by as much as this lever differs from them.
import numpy as np
import afmview as av

afm = av.connect()
afm.set(mode="fv", specimen="grating", probe="tap150", trigger_nN=100)
print(f"on the box: {afm.spring_constant} N/m, {afm.deflection_sensitivity:.1f} nm/V")

# 1. Sensitivity. At the bottom of a pit (bare silicon) the surface does not give: in contact, the lever bends as
#    far as the piezo pushes. The curve's forces were computed with the k and the sensitivity in use, so the slope
#    of its contact part (nN/nm) is k × s_in_use / s_true.
curve = afm.force_curve(0.5, 0.5, points=400)
contact = curve.retract > 0.4 * curve.retract.max()
slope = np.polyfit(curve.z[contact], curve.retract[contact], 1)[0]
s = afm.spring_constant * afm.deflection_sensitivity / slope
afm.deflection_sensitivity = s

# 2. Spring constant. Equipartition: ½ k ⟨z²⟩ = ½ k_B T, with ⟨z²⟩ the area under the thermal peak (V²) × s².
th = afm.thermal_tune(points=600, averages=200)
floor = np.median(np.r_[th.psd[:20], th.psd[-20:]])
df = th.frequency[1] - th.frequency[0]
z2 = np.clip(th.psd - 0.9 * floor, 0, None).sum() * df * s ** 2 * 1.07      # nm²; the tails outside the window hold 7 %
k = th.info["kT_aJ"] / z2
afm.spring_constant = k

true = afm.truth()["probe"]
print(f"sensitivity     {s:6.2f} nm/V   (true {true['deflection_sensitivity_nm_V']:.2f})")
print(f"spring constant {k:6.3f} N/m    (true {true['k_N_m']:.3f})")
print(f"resonance       {th.frequency[np.argmax(th.psd)]:6.2f} kHz    (true {true['f0_kHz']:.2f})")
av.show(curve.retract, "retract curve (nN): adhesion, then the contact slope")
av.show(th.psd, "thermal noise spectrum (V²/kHz)")
