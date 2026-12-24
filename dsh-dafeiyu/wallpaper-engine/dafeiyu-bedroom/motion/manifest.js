"use strict";
window.DAFEIYU_MOTION = {
  "version": 3,
  "codec": "vp9",
  "fps": 32,
  "resolution": [
    2560,
    1440
  ],
  "idles": {
    "bed_rest": {
      "id": "idle-bed-rest",
      "src": "motion/idle-bed-rest.webm",
      "scene": "scenes/pose-bed-rest.webp",
      "duration_sec": 4.0
    },
    "bed_phone": {
      "id": "idle-bed-phone",
      "src": "motion/idle-bed-phone.webm",
      "scene": "scenes/pose-bed-phone.webp",
      "duration_sec": 4.0
    },
    "bed_phone_supine": {
      "id": "idle-bed-phone-supine",
      "src": "motion/idle-bed-phone-supine.webm",
      "scene": "scenes/pose-bed-phone.webp",
      "duration_sec": 4.0
    },
    "bed_sleep": {
      "id": "idle-bed-sleep",
      "src": "motion/idle-bed-sleep.webm",
      "scene": "scenes/pose-bed-sleep.webp",
      "duration_sec": 4.0
    },
    "desk_neutral": {
      "id": "idle-desk-neutral",
      "src": "motion/idle-desk-neutral.webm",
      "scene": "scenes/pose-desk-neutral.webp",
      "duration_sec": 4.0
    },
    "desk_work": {
      "id": "idle-desk-work",
      "src": "motion/idle-desk-work.webm",
      "scene": "scenes/pose-desk-work.webp",
      "duration_sec": 4.0
    },
    "desk_study": {
      "id": "idle-desk-study",
      "src": "motion/idle-desk-study.webm",
      "scene": "scenes/pose-desk-study.webp",
      "duration_sec": 4.0
    },
    "desk_alert": {
      "id": "idle-desk-alert",
      "src": "motion/idle-desk-alert.webm",
      "scene": "scenes/pose-desk-alert.webp",
      "duration_sec": 4.0
    }
  },
  "actions": {
    "bed_happy": {
      "id": "act-bed-rest-happy",
      "src": "motion/act-bed-rest-happy.webm",
      "hostPose": "bed_rest",
      "scene": "scenes/pose-bed-happy.webp",
      "ambient": false,
      "duration_sec": 3.531
    },
    "bed_rest_stretch": {
      "id": "act-bed-rest-stretch",
      "src": "motion/act-bed-rest-stretch.webm",
      "hostPose": "bed_rest",
      "scene": "scenes/pose-bed-rest.webp",
      "ambient": true,
      "duration_sec": 4.531
    },
    "desk_work_stretch": {
      "id": "act-desk-work-stretch",
      "src": "motion/act-desk-work-stretch.webm",
      "hostPose": "desk_work",
      "scene": "scenes/pose-desk-work.webp",
      "ambient": true,
      "duration_sec": 3.531
    }
  },
  "transitions": {
    "bed_phone->bed_phone_supine": {
      "id": "trans-bed-phone-to-supine",
      "src": "motion/trans-bed-phone-to-supine.webm",
      "duration_sec": 4.031
    },
    "bed_phone_supine->bed_phone": {
      "id": "trans-bed-phone-supine-to-prone",
      "src": "motion/trans-bed-phone-supine-to-prone.webm",
      "duration_sec": 4.031
    },
    "bed_rest->bed_phone": {
      "id": "trans-bed-rest-to-phone",
      "src": "motion/trans-bed-rest-to-phone.webm",
      "duration_sec": 4.031
    },
    "bed_phone->bed_rest": {
      "id": "trans-bed-phone-to-rest",
      "src": "motion/trans-bed-phone-to-rest.webm",
      "duration_sec": 4.031
    },
    "bed_rest->bed_phone_supine": {
      "id": "trans-bed-rest-to-phone-supine",
      "src": "motion/trans-bed-rest-to-phone-supine.webm",
      "duration_sec": 3.031
    },
    "bed_phone_supine->bed_rest": {
      "id": "trans-bed-phone-supine-to-rest",
      "src": "motion/trans-bed-phone-supine-to-rest.webm",
      "duration_sec": 3.031
    },
    "bed_rest->bed_sleep": {
      "id": "trans-bed-rest-to-sleep",
      "src": "motion/trans-bed-rest-to-sleep.webm",
      "duration_sec": 5.281
    },
    "bed_sleep->bed_rest": {
      "id": "trans-bed-sleep-to-rest",
      "src": "motion/trans-bed-sleep-to-rest.webm",
      "duration_sec": 5.031
    },
    "bed_phone->bed_sleep": {
      "id": "trans-bed-phone-to-sleep",
      "src": "motion/trans-bed-phone-to-sleep.webm",
      "duration_sec": 4.781
    },
    "bed_phone_supine->bed_sleep": {
      "id": "trans-bed-phone-supine-to-sleep",
      "src": "motion/trans-bed-phone-supine-to-sleep.webm",
      "duration_sec": 4.781
    },
    "bed_rest->desk_neutral": {
      "id": "trans-bed-rest-to-desk-neutral",
      "src": "motion/trans-bed-rest-to-desk-neutral.webm",
      "duration_sec": 4.031
    },
    "desk_neutral->bed_rest": {
      "id": "trans-desk-neutral-to-bed-rest",
      "src": "motion/trans-desk-neutral-to-bed-rest.webm",
      "duration_sec": 6.656
    },
    "desk_neutral->desk_work": {
      "id": "trans-desk-neutral-to-work",
      "src": "motion/trans-desk-neutral-to-work.webm",
      "duration_sec": 2.531
    },
    "desk_work->desk_neutral": {
      "id": "trans-desk-work-to-neutral",
      "src": "motion/trans-desk-work-to-neutral.webm",
      "duration_sec": 2.531
    },
    "desk_neutral->desk_study": {
      "id": "trans-desk-neutral-to-study",
      "src": "motion/trans-desk-neutral-to-study.webm",
      "duration_sec": 2.531
    },
    "desk_study->desk_neutral": {
      "id": "trans-desk-study-to-neutral",
      "src": "motion/trans-desk-study-to-neutral.webm",
      "duration_sec": 2.531
    },
    "desk_work->desk_alert": {
      "id": "trans-desk-work-to-alert",
      "src": "motion/trans-desk-work-to-alert.webm",
      "duration_sec": 4.031
    },
    "desk_alert->desk_work": {
      "id": "trans-desk-alert-to-work",
      "src": "motion/trans-desk-alert-to-work.webm",
      "duration_sec": 4.031
    }
  },
  "choreography": {
    "bed_phone": [
      {
        "pose": "bed_phone",
        "random_sec": [
          45,
          90
        ]
      },
      {
        "transition": "bed_phone->bed_phone_supine"
      },
      {
        "pose": "bed_phone_supine",
        "random_sec": [
          35,
          75
        ]
      },
      {
        "transition": "bed_phone_supine->bed_phone"
      }
    ],
    "bed_rest": [
      {
        "pose": "bed_rest",
        "random_sec": [
          120,
          240
        ]
      },
      {
        "action": "bed_rest_stretch"
      }
    ],
    "desk_work": [
      {
        "pose": "desk_work",
        "random_sec": [
          150,
          270
        ]
      },
      {
        "action": "desk_work_stretch"
      }
    ]
  }
};
