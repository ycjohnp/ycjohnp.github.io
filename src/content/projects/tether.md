---
title: Tether
tagline: 7-DOF inchworm robot
summary: A 7-DOF inchworm robot made of three wireless modules that moves by alternating which end grips. I'm the hardware project manager.
context: Terra Labs, 2026 to now
order: 1
featured: true
cover: ../../assets/projects/tether/showcase-arch.jpg
coverAlt: Tether arched over its stand at the showcase, both ends down on a painted green disc
videos:
  - src: media/tether-showcase.mp4
    width: 1280
    height: 720
    poster: media/tether-showcase-poster.jpg
    caption: Moving on its stand at the showcase, at real speed
  - src: media/tether-sim.mp4
    width: 1280
    height: 890
    poster: media/tether-sim-poster.jpg
    caption: Tether climbing from the ground onto a ladder in the team's simulator
hero:
  video:
    src: media/tether-walk-16x.mp4
    width: 1280
    height: 720
    poster: media/tether-walk-16x-poster.jpg
  heading: It walks.
  text: On showcase night, Tether stepped from the green floor disc to the yellow one. It carried one end across and set it down in the port there, then lifted the other end free and stood up. Shown at 16× speed; the clip covers about five minutes.
gallery:
  - src: ../../assets/projects/tether/showcase-arch.jpg
    alt: Tether arched over its stand at the showcase, both ends down on a painted green disc, lit orange against a white wall
    caption: On its stand at the showcase, both ends down
  - src: ../../assets/projects/tether/showcase-standing.jpg
    alt: Tether standing upright on one end on the painted disc of its stand
    caption: Standing on one end
  - src: ../../assets/projects/tether/team.jpg
    alt: Six team members in a row, holding Tether stretched out between them
    caption: The team with Tether the same night
  - src: ../../assets/projects/tether/showcase-laptop.jpg
    alt: A laptop and a 3D mouse in the foreground, with Tether on its stand behind them
    caption: The stand from the control side
  - src: ../../assets/projects/tether/hardware.jpg
    alt: The real Tether robot arched over a green plywood floor disc, with one end standing on the disc in the foreground and the other end down behind it
    caption: Powered on in November, before the showcase
  - src: ../../assets/projects/tether/render.png
    alt: Render of Tether hanging from a ladder rung by one end
  - src: ../../assets/projects/tether/sim-editor.jpg
    alt: The team's web-based simulator replaying a ladder climb
    caption: The team's simulator replaying a ladder climb
facts:
  - label: Role
    value: Hardware project manager and co-project manager, with software PM Steve Lu
  - label: When
    value: September 2026 to now
  - label: Team
    value: About 8 people across mechanical, electrical and software
  - label: Stack
    value: ESP32, ESP-NOW, ROS, URDF, MuJoCo, motion capture, AprilTags
interactive: tether-walk
intro: cove-to-tether
sketches: [tether-ladder, terra, motor]
---

Tether turns a 7-DOF robotic arm into an untethered 7-DOF inchworm robot with a gripper on each end. It moves by switching which end is anchored. I own the mechanical and electrical design and help run the program.

## Running the project

- A roadmap of six validation gates, G0 to G5, from model freeze through integrated locomotion. Software de-risking runs in parallel with hardware bench tests.
- A shared source-of-truth repository: a numbered decision log, an open-questions and risk register, and specs tagged as verified or assumed.
- A sim-to-real rule: every fact about the robot is tagged verified, as-built, decided, or assumed, and nothing counts as verified without a measurement.

## Design decisions

- **Five modules down to three.** Each module is self-contained and wireless, and there are no separate end-effector modules.
- **A middle joint that spins 360° continuously.** The previous arm's joint limits left the IK unable to reach some poses. In the team's simulator, only the slip-ring wiring design finished both the ladder climb and the table loop.
- **No power between modules.** Each module has its own 5,000 mAh battery, aiming for about two hours of runtime. We dropped the BMS and rely on the motors' low-voltage shutoff plus a DC-DC converter per module.
- **Wireless everything.** One ESP32-class microcontroller per module. ESP-NOW first, Nordic Enhanced ShockBurst as the fallback, and BLE ruled out.
![Simulated robot gripping the lower rungs of a ladder](../../assets/projects/tether/sim-ladder-1.jpg)
![Simulated robot mid-step on the ladder](../../assets/projects/tether/sim-ladder-2.jpg)
![Simulated robot reaching a higher rung](../../assets/projects/tether/sim-ladder-3.jpg)
*The ladder climb in simulation, one end anchoring while the other reaches.*

- **Motion capture for localization.** SLAM is unreliable in dark, leafy outdoor conditions. AprilTags stay as the backup for docking.

## Walking between ports

Tether docks rather than grips. Each end is a connector that latches into a ring-shaped port, so the arm can stand anywhere a port is bolted down. I added docking to the team's simulator and built our showcase set in it: two tables, three floor discs and thirteen ports. The model at the top of this page is that set, replaying a walk from the floor to the far table.

- **One end always holds.** A latch closes only when the end is within 10 mm and 3° of seated, and the simulator won't release an end unless the other one is latched. Each step backs an end 6 cm out of its port, carries it over, and lowers it into the next. All six steps of the recorded walk seated within 0.3 mm.
- **Placed by reach.** On flat ground the arm can step up to 0.84 m between ports. That shrinks as the next port gets higher: 0.68 m at 0.44 m up, and nothing at 0.60 m. I set each distance in the set by changing one at a time and walking the whole route in physics until it failed. The gap between the tables is 0.32 m, and the walk still works at 0.58 m.
- **What isn't modeled yet.** The latches are ideal, the end effector and battery masses haven't been measured, and fold limits stand in for self-collision. The walk shows that the geometry works, not yet that the hardware will hold.

## Where it stands

The hardware works. On showcase night in December 2026, the real robot stepped from one floor disc to another. In simulation, it walks the whole showcase route.
