# Quick start: set the microscope, scan a frame, show it. Runs headless, live or in the exhibit's IDE.
import afmview as av

afm = av.connect()
afm.set(mode="tapping", specimen="grating", scan_size_um=30, lines=128)
print(afm.state()["probe"]["name"], "at", afm.drive_frequency, "kHz")
img = afm.acquire()                    # every channel of the mode, trace and retrace
print(img, img.pixel_nm, "nm per pixel")
print(afm.state()["warning"] or "the feedback loop is tracking")
av.show(img.height, "Height (nm): calibration grating, tapping")
av.show(img.height[64], "one scan line of the height (nm)")
