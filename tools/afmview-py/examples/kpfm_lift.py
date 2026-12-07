# Surface potential against lift height: the further the tip, the more of the surface (and of the cone and lever)
# it averages over, so the contrast between aluminium and gold fades. Frequency modulation senses the force
# gradient, which comes from the tip apex, and keeps more of it.
import numpy as np
import afmview as av

afm = av.connect()
afm.set(mode="kpfm", specimen="kpfm", scan_size_um=30, lines=128)
lifts = [10, 20, 40, 80, 150, 300]
contrast = {}
for how in ("am", "fm"):
    afm.set(kpfm_mode=how)
    contrast[how] = []
    for lift in lifts:
        afm.lift_height = lift
        v = afm.acquire()["potential_trace"]
        lo, hi = np.percentile(v, [3, 97])
        contrast[how].append(hi - lo)
print("lift (nm)   AM-KPFM (V)   FM-KPFM (V)")
for lift, am, fm in zip(lifts, contrast["am"], contrast["fm"]):
    print(f"{lift:8d}   {am:11.3f}   {fm:11.3f}")
true = afm.analyze("measure_potential")["rows"][0]
print("contact potential difference of the two metals in air:", true["truthText"])
av.show(afm.acquire()["potential_trace"], "surface potential (V), FM-KPFM at 300 nm lift")
av.show(np.array(contrast["fm"]), "FM-KPFM contrast (V) against lift height")
