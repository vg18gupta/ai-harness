                 AI Harness
                     |
                 Orchestrator
                     |
                RuntimeManager
                     |
          +----------+-----------+
          |                      |
     Local Runtime         Codeman Adapter
          |                      |
    PiProcessManager       Codeman HTTP API
          |                      |
       Pi RPC            +-------+-------+
                         |               |
                    Local Case      Docker Case
                                         |
                                      Podman
                                         |
                                       Pi RPC
