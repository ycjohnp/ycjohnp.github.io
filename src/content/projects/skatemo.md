---
title: SkateMo
tagline: Self-driving skateboard
summary: A self-driving skateboard. I led the six-person team and handled integration across perception, navigation and motor control.
context: USC Makers, 2025 to 2026
order: 7
featured: true
cover: ../../assets/projects/skatemo/team.jpg
coverAlt: The SkateMo team holding the skateboard
hero:
  video:
    src: media/skatemo-drive.mp4
    width: 1280
    height: 720
    poster: media/skatemo-drive-poster.jpg
  heading: It drives itself.
  text: SkateMo following a route it planned across USC's campus. The inset is the phone app, showing each command it sends the board, like FORWARD and TURN RIGHT.
callouts:
  src: ../../assets/projects/skatemo/underside.png
  alt: The underside of the SkateMo board, a plywood deck with a linear actuator on the front truck, taped wiring, a 3D-printed electronics enclosure in the middle and a hub motor wheel on the rear truck
  heading: Underneath the board
  text: Everything lives on the bottom of a plain plywood deck. The board steers the way a rider does, by tilting the front truck, so a linear actuator does the leaning.
  parts:
    - x: 14.6
      y: 32.3
      side: up
      text: <strong>Steering truck.</strong> A standard skateboard truck. Pushing on its hanger turns it, just as leaning does.
    - x: 17.2
      y: 40.3
      side: down
      text: <strong>Epoxy putty.</strong> Bonds the actuator's rod end to the truck's hanger.
    - x: 21.7
      y: 40.5
      side: up
      text: <strong>Potentiometer.</strong> Reads the truck's angle, so the controller knows where the steering actually is.
    - x: 37.7
      y: 31.5
      side: up
      text: <strong>Linear actuator.</strong> Pushes and pulls the hanger to steer left and right.
    - x: 66.2
      y: 50.7
      side: down
      text: <strong>Electronics enclosure.</strong> 3D-printed, holding the ESP32, two LiPo packs and the motor driver.
    - x: 85.3
      y: 34.7
      side: up
      text: <strong>Drive truck.</strong> Its wheel has a BLDC hub motor that moves the board.
gallery:
  - src: ../../assets/projects/skatemo/electronics-open.jpg
    alt: The electronics enclosure with its lid off, holding an ESP32 board, two LiPo batteries, a red motor driver board and a small breadboard, with thick red power leads and yellow XT60 connectors
    caption: Inside the electronics enclosure. An ESP32, two LiPo packs, the motor driver and a breadboard for the signal wiring.
  - src: ../../assets/projects/skatemo/team.jpg
    alt: The SkateMo team holding the skateboard
    caption: The SkateMo team
facts:
  - label: Role
    value: Technical project lead
  - label: When
    value: August 2025 to May 2026
  - label: Team
    value: Six people across electrical, mechanical and software
  - label: Stack
    value: OpenCV, YOLO, IMU and camera fusion, BLDC motor control
sketches: [makers-rocket, gear-pair]
---

SkateMo is a skateboard that drives itself to a destination you pick, avoiding obstacles along the way.

- **Perception.** OpenCV and YOLO obstacle detection, fused with camera and IMU data.
- **Planning.** A state-machine path planner built around how a skateboard steers.
- **Control.** BLDC motor firmware for speed, current limiting and direction.
- **App.** An iPhone app picks the destination on a map, plans the route, and sends turn commands to the board's ESP32 over Bluetooth Low Energy. A debug screen can drive the steering and motor by hand and tune how early before an intersection a turn starts.
- **Safety.** Start and stop, manual override and an emergency stop live in the app, so a rider can take over at any time. The camera view flags obstacles like people, and the board stops for them.
- **Integration.** I ran design reviews and full-system tests across all the subsystems.
