# PeakForce nanomechanics of a polymer blend: a force curve at every pixel gives a modulus map; its histogram on a
# logarithmic axis has one peak for polystyrene (glassy) and one for polyethylene (rubbery).
import numpy as np
import afmview as av

afm = av.connect()
afm.set(mode="pft", specimen="blend", scan_size_um=10, lines=128)
a = afm.acquire()
logE = np.log10(a["modulus_trace"])                     # DMT modulus, GPa
counts, edges = np.histogram(logE, bins=60)

# split the two populations (k-means in one dimension)
lo, hi = logE.min(), logE.max()
for _ in range(12):
    mid = (lo + hi) / 2
    lo, hi = logE[logE < mid].mean(), logE[logE >= mid].mean()
soft = logE < (lo + hi) / 2
print(f"stiff phase {10 ** np.median(logE[~soft]):.2f} GPa, soft phase {10 ** np.median(logE[soft]):.3f} GPa, soft fraction {soft.mean() * 100:.1f} %")
print(f"adhesion: {np.median(a['adhesion_trace'][~soft]):.1f} nN on the stiff phase, {np.median(a['adhesion_trace'][soft]):.1f} nN on the soft")
for row in afm.analyze("measure_modulus")["rows"]:
    print("built-in:", row["label"], row["text"], f"(true {row['truthText']})" if row["truthText"] else "")
if not all(afm.state()["probe"]["calibrated"].values()):
    print("The probe is not calibrated: these moduli are only as right as the numbers on its box (see calibrate_probe.py).")
av.show(logE, "log10 of the DMT modulus (GPa)")
av.show(counts.astype(float), "histogram of log modulus: LDPE left, PS right")
